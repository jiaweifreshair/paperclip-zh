import { randomUUID } from "node:crypto";
import type { PluginContext } from "@paperclipai/plugin-sdk";

/**
 * Stage 2: Company-owned AI identities & administrator handover.
 *
 * Security & concurrency invariants:
 * - AI positions (`org_identities`) belong strictly to `company_id`, NEVER to
 *   an individual employee or founding administrator.
 * - Cross-tenant `agentId` references are rejected against `public.agents`.
 * - Admin handover enforces verified caller identity AND an atomic `EXISTS`
 *   guard so concurrent crossed handovers `(A->B)` + `(B->A)` can NEVER leave
 *   a company with 0 active administrators.
 * - `bootstrapAdmin` allows a Paperclip company owner/admin to initialize the
 *   first governance administrator cleanly in production.
 */

export type OrgAdminRow = {
  companyId: string;
  userId: string;
  role: string;
  status: "active" | "disabled";
  handedOverTo: string | null;
};

export type OrgIdentityRow = {
  id: string;
  companyId: string;
  roleKey: string;
  displayName: string;
  agentId: string | null;
  status: "active" | "paused";
  ownedByCompany: boolean;
};

export type AdminCallerContext = {
  callerUserId?: string;
  callerIsAdmin?: boolean;
};

function tbl(ctx: PluginContext, name: string): string {
  return `${ctx.db.namespace}.${name}`;
}

export class OrgGovernanceService {
  constructor(private readonly ctx: PluginContext) {}

  async registerAdmin(companyId: string, userId: string, role = "admin"): Promise<OrgAdminRow> {
    const cleanUser = userId.trim();
    if (!cleanUser) throw new Error("userId is required");
    await this.ctx.db.execute(
      `INSERT INTO ${tbl(this.ctx, "org_admins")} (company_id, user_id, role, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (company_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active', handed_over_to = NULL, updated_at = now()`,
      [companyId, cleanUser, role],
    );
    return { companyId, userId: cleanUser, role, status: "active", handedOverTo: null };
  }

  /**
   * Initialize the first active governance administrator for a company.
   * Requires verified Paperclip company admin authority and fails if a different
   * active administrator already exists (use `handoverAdmin` instead).
   */
  async bootstrapAdmin(
    companyId: string,
    caller: { callerUserId: string; callerIsAdmin: boolean },
  ): Promise<OrgAdminRow> {
    const cleanUser = caller.callerUserId.trim();
    if (!caller.callerIsAdmin || !cleanUser) {
      throw new Error("Only a verified company administrator can bootstrap org governance.");
    }
    const existing = await this.ctx.db.query<{ user_id: string }>(
      `SELECT user_id FROM ${tbl(this.ctx, "org_admins")}
       WHERE company_id = $1 AND status = 'active'`,
      [companyId],
    );
    if (existing.length > 0 && !existing.some((r) => r.user_id === cleanUser)) {
      throw new Error(
        `Company ${companyId} already has active administrator(s); use zhimai_admin_handover instead.`,
      );
    }
    return this.registerAdmin(companyId, cleanUser, "admin");
  }

  async isActiveAdmin(companyId: string, userId: string): Promise<boolean> {
    const cleanUser = userId.trim();
    if (!cleanUser) return false;
    const rows = await this.ctx.db.query<{ status: string }>(
      `SELECT status FROM ${tbl(this.ctx, "org_admins")} WHERE company_id = $1 AND user_id = $2`,
      [companyId, cleanUser],
    );
    return rows[0]?.status === "active";
  }

  async assertActiveAdmin(companyId: string, userId: string): Promise<void> {
    if (!(await this.isActiveAdmin(companyId, userId))) {
      throw new Error(`User "${userId}" is not an active administrator of company ${companyId}`);
    }
  }

  /**
   * Hand over administration from `fromUserId` to `toUserId` and disable the departing admin.
   *
   * Atomic invariant: the disable `UPDATE` requires `status = 'active'` AND an `EXISTS`
   * predicate proving at least one OTHER active admin remains, preventing concurrent
   * crossed handovers `(A->B)` & `(B->A)` from leaving 0 active administrators.
   */
  async handoverAdmin(
    companyId: string,
    fromUserId: string,
    toUserId: string,
    caller?: AdminCallerContext,
  ): Promise<{ disabledAdmin: string; activeAdmin: string; activeIdentities: number }> {
    const from = fromUserId.trim();
    const to = toUserId.trim();
    if (!from || !to || from === to) {
      throw new Error("Handover requires distinct fromUserId and toUserId");
    }

    if (caller !== undefined) {
      if (!caller.callerIsAdmin || !caller.callerUserId?.trim()) {
        throw new Error("Only an authenticated company administrator can execute admin handover.");
      }
      if (caller.callerUserId.trim() !== from) {
        throw new Error(
          `Caller "${caller.callerUserId}" cannot hand over administrator "${from}"; the active admin must initiate their own handover.`,
        );
      }
    }

    await this.assertActiveAdmin(companyId, from);

    // Activate successor first so the company is never left admin-less.
    await this.registerAdmin(companyId, to, "admin");

    const updated = await this.ctx.db.execute(
      `UPDATE ${tbl(this.ctx, "org_admins")}
       SET status = 'disabled', handed_over_to = $1, updated_at = now()
       WHERE company_id = $2 AND user_id = $3 AND status = 'active'
         AND EXISTS (
           SELECT 1 FROM ${tbl(this.ctx, "org_admins")} other
           WHERE other.company_id = $2 AND other.user_id <> $3 AND other.status = 'active'
         )`,
      [to, companyId, from],
    );
    if (updated.rowCount !== 1) {
      throw new Error(
        `Admin handover aborted for "${from}": concurrent handover detected or no active successor remains.`,
      );
    }

    const identities = await this.listIdentities(companyId);
    await this.ctx.activity.log({
      companyId,
      message: `Admin handover completed: ${from} disabled -> ${to} active (${identities.length} company AI identities unaffected)`,
      entityType: "plugin_org_admin_handover",
      metadata: { from, to, activeIdentities: identities.length },
    });

    return {
      disabledAdmin: from,
      activeAdmin: to,
      activeIdentities: identities.filter((i) => i.status === "active").length,
    };
  }

  async registerIdentity(
    companyId: string,
    input: { roleKey: string; displayName: string; agentId?: string | null },
  ): Promise<OrgIdentityRow> {
    const roleKey = input.roleKey.trim();
    if (!/^[a-z0-9_-]{1,48}$/i.test(roleKey)) {
      throw new Error(`Invalid roleKey: ${roleKey}`);
    }
    const agentId = input.agentId?.trim() || null;
    if (agentId) {
      const agentRows = await this.ctx.db.query<{ id: string }>(
        `SELECT id FROM public.agents WHERE id = $1 AND company_id = $2`,
        [agentId, companyId],
      );
      if (!agentRows[0]) {
        throw new Error(`Agent "${agentId}" does not belong to company ${companyId}`);
      }
    }

    const id = randomUUID();
    await this.ctx.db.execute(
      `INSERT INTO ${tbl(this.ctx, "org_identities")}
       (id, company_id, role_key, display_name, agent_id, status, owned_by_company)
       VALUES ($1, $2, $3, $4, $5, 'active', true)
       ON CONFLICT (company_id, role_key) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         agent_id = EXCLUDED.agent_id,
         status = 'active',
         owned_by_company = true,
         updated_at = now()`,
      [id, companyId, roleKey, input.displayName.trim() || roleKey, agentId],
    );

    const persisted = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT id, company_id, role_key, display_name, agent_id, status, owned_by_company
       FROM ${tbl(this.ctx, "org_identities")}
       WHERE company_id = $1 AND role_key = $2`,
      [companyId, roleKey],
    );
    const row = persisted[0];
    return {
      id: row ? String(row.id) : id,
      companyId,
      roleKey,
      displayName: row ? String(row.display_name) : input.displayName.trim() || roleKey,
      agentId: row?.agent_id ? String(row.agent_id) : agentId,
      status: (row ? String(row.status) : "active") as "active" | "paused",
      ownedByCompany: row ? Boolean(row.owned_by_company) : true,
    };
  }

  async listIdentities(companyId: string): Promise<OrgIdentityRow[]> {
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT id, company_id, role_key, display_name, agent_id, status, owned_by_company
       FROM ${tbl(this.ctx, "org_identities")}
       WHERE company_id = $1
       ORDER BY role_key ASC`,
      [companyId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      companyId: String(r.company_id),
      roleKey: String(r.role_key),
      displayName: String(r.display_name),
      agentId: r.agent_id ? String(r.agent_id) : null,
      status: String(r.status) as "active" | "paused",
      ownedByCompany: Boolean(r.owned_by_company),
    }));
  }

  /**
   * Resolve the authoritative company-owned role keys bound to an active AI agent.
   * Never trust self-asserted `roleKey` parameters from tool inputs.
   */
  async resolveAgentRoles(companyId: string, agentId: string): Promise<string[]> {
    const cleanAgent = agentId.trim();
    if (!cleanAgent) return [];
    const rows = await this.ctx.db.query<{ role_key: string }>(
      `SELECT role_key FROM ${tbl(this.ctx, "org_identities")}
       WHERE company_id = $1 AND agent_id = $2 AND status = 'active'`,
      [companyId, cleanAgent],
    );
    return rows.map((r) => String(r.role_key)).filter(Boolean);
  }
}
