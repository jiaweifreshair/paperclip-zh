import { randomUUID } from "node:crypto";
import type { PluginContext, PluginDatabaseWrite } from "@paperclipai/plugin-sdk";
import type { CompanyEventStream } from "../events/stream.js";
import type { FlowDefinitionSpec } from "./engine.js";

export type Ganglion = { leadRole: string; memberRoles: string[]; mission: string; sop: string };
export type GanglionMember = {
  roleKey: string; displayName: string; agentId: string | null; status: "active" | "paused" | "vacant";
};
export type GanglionView = Ganglion & { members: GanglionMember[] };

type Definition = {
  id: string; scene: string; name: string; version: string; rev: number;
  enabled: boolean; require_source: boolean; spec: FlowDefinitionSpec | string;
};
const scenePattern = /^gang_[a-f0-9]{32}$/;
export const isGanglion = (scene: string) => scenePattern.test(scene);
export const hasGanglionPrefix = (scene: string) => scene.startsWith("gang_");

export function latestDefinitions<T extends { scene: string; version: string }>(rows: T[]): T[] {
  const latest = new Map<string, T>();
  for (const row of rows) {
    if (!isGanglion(row.scene)) continue;
    const prev = latest.get(row.scene);
    if (!prev || Number(prev.version.slice(1)) < Number(row.version.slice(1))) latest.set(row.scene, row);
  }
  return rows.filter(row => !isGanglion(row.scene) || latest.get(row.scene) === row);
}

function clean(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || value.includes("\0")) {
    throw new Error(`${label}须填写 1 至 ${max} 个字符。`);
  }
  return value.trim();
}

function role(value: unknown): string {
  const key = clean(value, "岗位", 48);
  if (!/^[a-z0-9_-]+$/i.test(key)) throw new Error("岗位标识无效。");
  return key;
}

export class GanglionRegistry {
  constructor(
    private readonly ctx: PluginContext,
    private readonly sensitive: (value: string) => string | null,
    private readonly events?: CompanyEventStream,
    private readonly directoryLock?: (companyId: string, adminId: string) => PluginDatabaseWrite,
  ) {}

  private get definitions() { return this.ctx.db.namespace + ".flow_definitions"; }

  private async list(companyId: string) {
    const rows = await this.ctx.db.query<Definition>(
      `SELECT id, scene, version, name, enabled, require_source, rev, spec FROM ${this.definitions}
       WHERE company_id = $1 AND scene LIKE 'gang_%'`, [companyId],
    );
    return latestDefinitions(rows.filter(row => isGanglion(row.scene)));
  }

  async current(companyId: string, scene: string) {
    const row = (await this.list(companyId)).find(r => r.scene === scene);
    if (!row) throw new Error("未找到此神经节。");
    return row;
  }

  async members(companyId: string, group: Ganglion): Promise<GanglionMember[]> {
    const rows = await this.ctx.db.query<{
      role_key: string; display_name: string; agent_id: string | null; status: string; agent_status: string | null;
    }>(
      `SELECT i.role_key, i.display_name, i.status, a.id AS agent_id, a.status AS agent_status
       FROM ${this.ctx.db.namespace}.org_identities i
       LEFT JOIN public.agents a ON a.id = i.agent_id AND a.company_id = i.company_id
       WHERE i.company_id = $1 AND i.owned_by_company = true`, [companyId],
    );
    return group.memberRoles.map(roleKey => {
      const row = rows.find(r => r.role_key === roleKey);
      const active = row?.status === "active" && !!row.agent_id && ["running", "idle", "active"].includes(row.agent_status ?? "");
      return {
        roleKey, displayName: row?.display_name || roleKey,
        agentId: active ? row.agent_id : null,
        status: !row?.agent_id ? "vacant" : active ? "active" : "paused",
      };
    });
  }

  async ready(companyId: string, group: Ganglion) {
    const members = await this.members(companyId, group);
    if (members.some(m => m.status !== "active")) throw new Error("神经节有岗位暂停、空缺或不可用，请检查成员绑定。");
    if (new Set(members.map(m => m.agentId)).size !== members.length) {
      throw new Error("不同岗位须绑定不同的 AI 神经元。");
    }
    return members;
  }

  async dispatch(companyId: string, spec: FlowDefinitionSpec, definitionId?: string) {
    const current = await this.current(companyId, spec.scene);
    if (!current.enabled || !spec.ganglion) throw new Error("神经节已暂停或配置无效。");
    if (definitionId && current.id !== definitionId) throw new Error("神经节已更新，请刷新后重新发起。");
    return this.ready(companyId, spec.ganglion);
  }

  async assertChild(companyId: string, parentId: string | null, leadId: string | null,
    caller: { issueId?: string; agentId?: string; runId?: string }) {
    if (!parentId || !leadId || !caller.agentId || !caller.runId) throw new Error("子任务缺少派发凭证。");
    const child = await this.ctx.db.query<{ id: string }>(
      `SELECT id FROM public.issues
       WHERE company_id = $1 AND parent_id = $2 AND assignee_agent_id = $3 AND created_by_agent_id = $4
         AND status IN ('todo', 'in_progress')
         AND ($5::uuid IS NULL OR id = $5::uuid)
         AND (execution_run_id = $6 OR checkout_run_id = $6
           OR ($5::uuid IS NOT NULL AND execution_run_id IS NULL AND checkout_run_id IS NULL))`,
      [companyId, parentId, caller.agentId, leadId, caller.issueId || null, caller.runId],
    );
    if (child.length !== 1) throw new Error("无权访问此神经节子任务。");
  }

  async checkToggle(companyId: string, scene: string, id: string, enabled: boolean) {
    const current = await this.current(companyId, scene);
    if (id !== current.id) throw new Error("不能切换历史版本，请刷新神经节。");
    const spec: FlowDefinitionSpec = typeof current.spec === "string" ? JSON.parse(current.spec) : current.spec;
    if (!spec.ganglion) throw new Error("神经节配置无效。");
    if (enabled) await this.ready(companyId, spec.ganglion);
  }

  async save(companyId: string, adminId: string, input: Record<string, unknown>) {
    const name = clean(input.name, "神经节名称", 140).normalize("NFKC").replace(/\s+/gu, " ");
    const leadRole = role(input.leadRole);
    const mission = clean(input.mission, "职责", 500);
    const sop = clean(input.sop, "SOP", 4000);
    if (name.length > 140 || [name, mission, sop].some(s => this.sensitive(s))) {
      throw new Error("请检查名称长度并移除敏感信息。");
    }
    if (!Array.isArray(input.memberRoles) || input.memberRoles.length < 2 || input.memberRoles.length > 32) {
      throw new Error("神经节须包含 2 至 32 个岗位。");
    }
    const memberRoles = input.memberRoles.map(role);
    if (!memberRoles.includes(leadRole) || new Set(memberRoles).size !== memberRoles.length) {
      throw new Error("成员必须包含主岗，各岗位不可重复。");
    }
    const ganglion = { leadRole, memberRoles, mission, sop };
    const existing = await this.list(companyId);
    const editing = input.scene !== undefined;
    const scene = editing ? clean(input.scene, "神经节", 37) : "gang_" + randomUUID().replaceAll("-", "");
    const old = existing.find(row => row.scene === scene);
    if (editing && (!old || old.rev !== input.expectedRev)) throw new Error("神经节已更新或不存在，请刷新后重试。");
    if (!editing && input.expectedRev !== undefined) throw new Error("创建神经节时无需指定版本。");
    if (existing.some(r => r.scene !== scene && r.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("同一组织内的神经节名称不能重复。");
    }
    const members = await this.ready(companyId, ganglion);
    const lead = members.find(row => row.roleKey === leadRole)!;
    const id = randomUUID();
    const version = "g" + (old ? Number(old.version.slice(1)) + 1 : 1);
    const rev = (old?.rev ?? 0) + 1;
    const enabled = old?.enabled ?? true;
    const requireSource = old?.require_source ?? false;
    const spec: FlowDefinitionSpec = {
      scene, name, detail: mission, ganglion,
      steps: [{
        code: "D01", name: "组织协作与汇总交付", role: leadRole, roleName: lead.displayName,
        mode: "draft", requiredFields: ["目标"], draftAllowedFields: ["目标"], output: mission,
      }],
    };
    // Serialize concurrent name checks per organization using an existing admin row.
    // The host rolls the entire batch back if any statement does not affect exactly one row.
    const admins = this.ctx.db.namespace + ".org_admins";
    const writes: PluginDatabaseWrite[] = [this.directoryLock ? this.directoryLock(companyId, adminId) : {
      sql: `UPDATE ${admins} SET status = status
            WHERE company_id = $1 AND user_id = (SELECT user_id FROM ${admins} WHERE company_id = $1 ORDER BY user_id LIMIT 1)
              AND EXISTS (SELECT 1 FROM ${admins} WHERE company_id = $1 AND user_id = $2 AND status = 'active')`,
      params: [companyId, adminId],
    }];
    if (old) {
      writes.push({
        sql: `UPDATE ${this.definitions} SET enabled = $1, require_source = $2, rev = rev + 1, updated_at = now()
              WHERE company_id = $3 AND id = $4 AND rev = $5`,
        params: [false, requireSource, companyId, old.id, old.rev],
      });
    }
    writes.push({
      sql: `INSERT INTO ${this.definitions} (id, company_id, scene, version, name, detail, spec, enabled, require_source, rev)
            SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10
            WHERE NOT EXISTS (
              SELECT 1 FROM ${this.definitions} d
              WHERE d.company_id = $2 AND d.scene <> $3 AND d.spec -> 'ganglion' IS NOT NULL AND lower(d.name) = lower($5)
              AND NOT EXISTS (
                SELECT 1 FROM ${this.definitions} n WHERE n.company_id = d.company_id AND n.scene = d.scene
                AND (length(n.version), n.version) > (length(d.version), d.version)
              )
            )`,
      params: [id, companyId, scene, version, name, mission, JSON.stringify(spec), enabled, requireSource, rev],
    });
    await this.ctx.db.executeAtomic(writes);
    await this.ctx.activity.log({
      companyId, entityType: "plugin_flow_definition", entityId: id, message: `Ganglion ${scene} saved`,
      metadata: { scene, version, rev, adminId, leadRole, memberRoles },
    });
    await this.events?.emit(companyId, "flow.definition_updated", "flow_definition", id, { scene, version, rev, enabled });
    return { id, scene, name, version, rev, enabled, requireSource, detail: mission, stepCount: 1, ganglion };
  }
}
