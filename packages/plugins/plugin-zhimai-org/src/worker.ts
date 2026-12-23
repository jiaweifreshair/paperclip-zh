import { definePlugin, runWorker, type PluginContext, type ToolResult, type ToolRunContext } from "@paperclipai/plugin-sdk";
import manifest, { FEISHU_SYNC_JOB_KEY } from "./manifest.js";
import {
  FlowEngine,
  sanitizeCaseSummary,
  sanitizeCaseView,
  type FlowDefinitionSpec,
} from "./flows/engine.js";
import { FeishuSyncService } from "./feishu/sync.js";
import type { FeishuRegion, FeishuSourceType } from "./feishu/client.js";
import { OrgGovernanceService } from "./org/governance.js";
import { BusinessEntityStore, type EntityRefs } from "./entities/store.js";
import { DecisionMemoryStore } from "./memory/decisions.js";
import { CompanyEventStream } from "./events/stream.js";

function okResult(data: unknown): ToolResult {
  return { content: JSON.stringify(data), data };
}

function errResult(err: unknown): ToolResult {
  return { error: err instanceof Error ? err.message : String(err) };
}

function obj(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

function callerInfo(p: Record<string, unknown>) {
  return {
    callerUserId: typeof p.__mcpCallerUserId === "string" ? p.__mcpCallerUserId : "",
    callerRole: typeof p.__mcpCallerRole === "string" ? p.__mcpCallerRole : "",
    callerIsAdmin: p.__mcpCallerIsAdmin === true,
  };
}

function toolMeta(name: string) {
  const decl = manifest.tools?.find((t) => t.name === name);
  if (!decl) throw new Error(`Missing manifest tool declaration for ${name}`);
  return {
    displayName: decl.displayName,
    description: decl.description,
    parametersSchema: decl.parametersSchema,
  };
}

export function createZhimaiOrgPlugin(deps: { fetchFn?: typeof fetch; now?: () => number } = {}) {
  return definePlugin({
    async setup(ctx: PluginContext) {
      const governance = new OrgGovernanceService(ctx);
      const entities = new BusinessEntityStore(ctx, { now: deps.now });
      const memories = new DecisionMemoryStore(ctx);
      const events = new CompanyEventStream(ctx);
      const flows = new FlowEngine(ctx, { entities, memories, events, now: deps.now });
      const feishu = new FeishuSyncService(ctx, { ...deps, entities, events });

      const wrap =
        (fn: (p: Record<string, unknown>, runCtx: ToolRunContext) => Promise<unknown>) =>
        async (params: unknown, runCtx: ToolRunContext): Promise<ToolResult> => {
          try {
            if (!runCtx.companyId) throw new Error("companyId is required in ToolRunContext");
            return okResult(await fn(obj(params), runCtx));
          } catch (err) {
            return errResult(err);
          }
        };

      ctx.tools.register(
        "zhimai_flow_install",
        toolMeta("zhimai_flow_install"),
        wrap((p, runCtx) =>
          flows.installDefinitions(
            runCtx.companyId,
            String(p.version ?? ""),
            (p.plans as FlowDefinitionSpec[]) ?? [],
          ),
        ),
      );

      ctx.tools.register(
        "zhimai_flow_list",
        toolMeta("zhimai_flow_list"),
        wrap(async (p, runCtx) => {
          const listed = await flows.listFlows(runCtx.companyId, {
            scene: typeof p.scene === "string" ? p.scene : undefined,
            state: typeof p.state === "string" ? p.state : undefined,
            limit: typeof p.limit === "number" ? p.limit : undefined,
          });
          return {
            definitions: listed.definitions,
            cases: listed.cases.map(sanitizeCaseSummary),
          };
        }),
      );

      ctx.tools.register(
        "zhimai_flow_start",
        toolMeta("zhimai_flow_start"),
        wrap(async (p, runCtx) => {
          const caller = callerInfo(p);
          const view = await flows.startCase(runCtx.companyId, {
            scene: String(p.scene ?? ""),
            version: typeof p.version === "string" ? p.version : undefined,
            idempotencyKey: typeof p.idempotencyKey === "string" ? p.idempotencyKey : undefined,
            entityRefs:
              p.entityRefs && typeof p.entityRefs === "object"
                ? (p.entityRefs as EntityRefs)
                : undefined,
            materials:
              p.materials && typeof p.materials === "object"
                ? (p.materials as Record<string, string>)
                : undefined,
            inputText: typeof p.inputText === "string" ? p.inputText : undefined,
            referenceSourceId:
              typeof p.referenceSourceId === "string" ? p.referenceSourceId : undefined,
            createTrackingIssue: Boolean(p.createTrackingIssue),
            auth: {
              roleKey: typeof p.roleKey === "string" ? p.roleKey : undefined,
              isAdmin: caller.callerIsAdmin,
            },
          });
          return sanitizeCaseView(view);
        }),
      );

      ctx.tools.register(
        "zhimai_flow_read",
        toolMeta("zhimai_flow_read"),
        wrap(async (p, runCtx) => sanitizeCaseView(await flows.readCase(runCtx.companyId, String(p.caseId ?? "")))),
      );

      ctx.tools.register(
        "zhimai_flow_submit",
        toolMeta("zhimai_flow_submit"),
        wrap(async (p, runCtx) =>
          sanitizeCaseView(
            await flows.submitStep(runCtx.companyId, {
              caseId: String(p.caseId ?? ""),
              expectedRev: Number(p.expectedRev),
              action: String(p.action ?? "") as "supply" | "confirm" | "draft" | "stop",
              idempotencyKey: typeof p.idempotencyKey === "string" ? p.idempotencyKey : undefined,
              expectedUpstreamHash:
                typeof p.expectedUpstreamHash === "string" ? p.expectedUpstreamHash : undefined,
              materials:
                p.materials && typeof p.materials === "object"
                  ? (p.materials as Record<string, string>)
                  : undefined,
              inputText: typeof p.inputText === "string" ? p.inputText : undefined,
              decision: typeof p.decision === "string" ? p.decision : undefined,
              proof: typeof p.proof === "string" ? p.proof : undefined,
              approvalId: typeof p.approvalId === "string" ? p.approvalId : undefined,
              draftText: typeof p.draftText === "string" ? p.draftText : undefined,
            }),
          ),
        ),
      );

      ctx.tools.register(
        "zhimai_flow_deliver",
        toolMeta("zhimai_flow_deliver"),
        wrap(async (p, runCtx) =>
          sanitizeCaseView(
            await flows.decideDelivery(runCtx.companyId, {
              caseId: String(p.caseId ?? ""),
              expectedRev: Number(p.expectedRev),
              decision: String(p.decision ?? "") as "accept" | "return",
              proof: String(p.proof ?? ""),
              actor: typeof p.actor === "string" ? p.actor : undefined,
              idempotencyKey: typeof p.idempotencyKey === "string" ? p.idempotencyKey : undefined,
              entityRefs:
                p.entityRefs && typeof p.entityRefs === "object"
                  ? (p.entityRefs as EntityRefs)
                  : undefined,
            }),
          ),
        ),
      );

      ctx.tools.register(
        "zhimai_feishu_connect",
        toolMeta("zhimai_feishu_connect"),
        wrap((p, runCtx) =>
          feishu.connect(runCtx.companyId, {
            sourceKey: String(p.sourceKey ?? ""),
            sourceType: String(p.sourceType ?? "") as FeishuSourceType,
            region: p.region === "intl" ? ("intl" as FeishuRegion) : p.region === "cn" ? ("cn" as FeishuRegion) : undefined,
            title: typeof p.title === "string" ? p.title : undefined,
            token: String(p.token ?? ""),
            tableId: typeof p.tableId === "string" ? p.tableId : undefined,
            recordId: typeof p.recordId === "string" ? p.recordId : undefined,
            viewId: typeof p.viewId === "string" ? p.viewId : undefined,
            appIdSecretRef: p.appIdSecretRef,
            appSecretRef: p.appSecretRef,
            grants: Array.isArray(p.grants) ? p.grants.map(String) : undefined,
            syncToWiki: Boolean(p.syncToWiki),
          }),
        ),
      );

      ctx.tools.register(
        "zhimai_feishu_sync",
        toolMeta("zhimai_feishu_sync"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          return feishu.syncSource(runCtx.companyId, String(p.sourceId ?? ""), {
            acknowledgeReview: Boolean(p.acknowledgeReview),
            expectedContentHash:
              typeof p.expectedContentHash === "string" ? p.expectedContentHash : undefined,
            callerIsAdmin: caller.callerIsAdmin,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_feishu_read",
        toolMeta("zhimai_feishu_read"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          return feishu.readSource(
            runCtx.companyId,
            String(p.sourceId ?? ""),
            typeof p.roleKey === "string" ? p.roleKey : undefined,
            { callerIsAdmin: caller.callerIsAdmin },
          );
        }),
      );

      ctx.tools.register(
        "zhimai_org_identity_register",
        toolMeta("zhimai_org_identity_register"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can register org AI identities.");
          }
          return governance.registerIdentity(runCtx.companyId, {
            roleKey: String(p.roleKey ?? ""),
            displayName: String(p.displayName ?? ""),
            agentId: typeof p.agentId === "string" ? p.agentId : null,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_admin_bootstrap",
        toolMeta("zhimai_admin_bootstrap"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          return governance.bootstrapAdmin(runCtx.companyId, {
            callerUserId: caller.callerUserId,
            callerIsAdmin: caller.callerIsAdmin,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_admin_handover",
        toolMeta("zhimai_admin_handover"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          return governance.handoverAdmin(
            runCtx.companyId,
            String(p.fromUserId ?? ""),
            String(p.toUserId ?? ""),
            { callerUserId: caller.callerUserId, callerIsAdmin: caller.callerIsAdmin },
          );
        }),
      );

      ctx.tools.register(
        "zhimai_entity_lookup",
        toolMeta("zhimai_entity_lookup"),
        wrap((p, runCtx) => {
          const caller = callerInfo(p);
          return entities.lookup(
            runCtx.companyId,
            {
              customer: typeof p.customer === "string" ? p.customer : undefined,
              order: typeof p.order === "string" ? p.order : undefined,
              product: typeof p.product === "string" ? p.product : undefined,
              session: typeof p.session === "string" ? p.session : undefined,
            },
            {
              roleKey: typeof p.roleKey === "string" ? p.roleKey : undefined,
              isAdmin: caller.callerIsAdmin,
            },
          );
        }),
      );

      ctx.tools.register(
        "zhimai_memory_recall",
        toolMeta("zhimai_memory_recall"),
        wrap((p, runCtx) =>
          memories.recall(runCtx.companyId, {
            scene: typeof p.scene === "string" ? p.scene : undefined,
            query: typeof p.query === "string" ? p.query : undefined,
            limit: typeof p.limit === "number" ? p.limit : undefined,
          }),
        ),
      );

      ctx.tools.register(
        "zhimai_events_poll",
        toolMeta("zhimai_events_poll"),
        wrap((p, runCtx) =>
          events.poll(
            runCtx.companyId,
            typeof p.afterSeq === "number" ? p.afterSeq : 0,
            typeof p.limit === "number" ? p.limit : 50,
          ),
        ),
      );

      ctx.jobs.register(FEISHU_SYNC_JOB_KEY, async () => {
        await feishu.syncDue();
      });

      ctx.data.register("flows", async (params) => {
        const companyId = String(params.companyId ?? "");
        if (!companyId) throw new Error("companyId is required");
        const listed = await flows.listFlows(companyId);
        return {
          definitions: listed.definitions,
          cases: listed.cases.map(sanitizeCaseSummary),
        };
      });

      ctx.data.register("events", async (params) => {
        const companyId = String(params.companyId ?? "");
        if (!companyId) throw new Error("companyId is required");
        return events.poll(companyId, Number(params.afterSeq ?? 0), Number(params.limit ?? 50));
      });

      ctx.actions.register("feishu-sync-due", async (params) => {
        const companyId = typeof params.companyId === "string" ? params.companyId : undefined;
        return { synced: await feishu.syncDue(companyId) };
      });
    },
  });
}

const plugin = createZhimaiOrgPlugin();

export default plugin;

runWorker(plugin, import.meta.url);
