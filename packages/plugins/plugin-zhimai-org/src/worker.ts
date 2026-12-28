import { definePlugin, runWorker, type PluginContext, type ToolResult, type ToolRunContext } from "@paperclipai/plugin-sdk";
import manifest, { FEISHU_SYNC_JOB_KEY } from "./manifest.js";
import {
  detectSensitiveLeak,
  FlowEngine,
  sanitizeCaseSummary,
  sanitizeCaseView,
  type FlowDefinitionSpec,
} from "./flows/engine.js";
import { isGanglion } from "./flows/ganglion.js";
import { parseStructuredText } from "./flows/calculators.js";
import { protectSourceResult, SourceError } from "./feishu/manual.js";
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

type ResolvedCaller = {
  callerUserId: string;
  callerAgentId: string;
  callerRunId: string;
  callerRoles: string[];
  callerIsAdmin: boolean;
};

async function resolveCallerContext(
  p: Record<string, unknown>,
  runCtx: ToolRunContext,
  governance: OrgGovernanceService,
): Promise<ResolvedCaller> {
  const agentId = runCtx.agentId?.trim() ?? "";
  const runId = runCtx.runId?.trim() ?? "";
  // Security invariant (P0-1 / P0-2): When invoked by an AI agent (non-empty `runCtx.agentId`),
  // NEVER trust `__mcpCaller*` keys or self-asserted `roleKey`; resolve authoritative company
  // roles strictly from `org_identities` mapped to `runCtx.agentId`.
  if (agentId) {
    const roles = await governance.resolveAgentRoles(runCtx.companyId, agentId);
    return {
      callerUserId: "",
      callerAgentId: agentId,
      callerRunId: runId,
      callerRoles: roles,
      callerIsAdmin: false,
    };
  }
  const callerUserId = typeof p.__mcpCallerUserId === "string" ? p.__mcpCallerUserId.trim() : "";
  const callerRole = typeof p.__mcpCallerRole === "string" ? p.__mcpCallerRole.trim() : "";
  let memberRoles: string[] = [];
  if (callerUserId) {
    try {
      memberRoles = await governance.resolveUserRoles(runCtx.companyId, callerUserId);
    } catch {
      memberRoles = [];
    }
  }
  const combinedRoles = [...new Set([...(callerRole ? [callerRole] : []), ...memberRoles])];
  return {
    callerUserId,
    callerAgentId: "",
    callerRunId: runId,
    callerRoles: combinedRoles,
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
      const feishu = new FeishuSyncService(ctx, { ...deps, entities, memories, events });

      // Bidirectional approval reconciliation: when a verified board user approves/rejects a
      // Paperclip native confirmation card directly in Web UI, reconcile the linked flow case.
      if (typeof ctx.events?.on === "function") {
        ctx.events.on("approval.decided", async (event) => {
          const payload = (event.payload ?? {}) as Record<string, unknown>;
          if (payload.interactionKind !== "request_confirmation") return;
          const interactionId =
            typeof payload.interactionId === "string" ? payload.interactionId.trim() : "";
          const interactionStatus =
            payload.interactionStatus === "accepted" || payload.interactionStatus === "rejected"
              ? payload.interactionStatus
              : null;
          const issueId = event.entityType === "issue" ? event.entityId?.trim() ?? "" : "";
          const actorUserId = event.actorType === "user" ? event.actorId?.trim() ?? "" : "";
          if (!event.companyId || !issueId || !interactionId || !interactionStatus || !actorUserId) {
            return;
          }
          try {
            const isAdmin = await governance.isActiveAdmin(event.companyId, actorUserId);
            const roleKeys = await governance.resolveUserRoles(event.companyId, actorUserId);
            await flows.reconcileNativeConfirmation(event.companyId, {
              issueId,
              interactionId,
              status: interactionStatus,
              actorUserId,
              reason:
                typeof payload.rejectionReason === "string" ? payload.rejectionReason : null,
              caller: { userId: actorUserId, roleKeys, isAdmin },
            });
          } catch {
            // Best-effort auto-reconciliation; desktop/MCP explicit confirm remains authoritative.
          }
        });
      }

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
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can install or upgrade flow definitions.");
          }
          return flows.installDefinitions(
            runCtx.companyId,
            String(p.version ?? ""),
            (p.plans as FlowDefinitionSpec[]) ?? [],
          );
        }),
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
          const caller = await resolveCallerContext(p, runCtx, governance);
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
            autoOrchestrate:
              typeof p.autoOrchestrate === "boolean" ? p.autoOrchestrate : true,
            auth: {
              roleKeys: caller.callerRoles,
              isAdmin: caller.callerIsAdmin,
            },
          });
          return sanitizeCaseView(view);
        }),
      );

      ctx.tools.register(
        "zhimai_flow_read",
        toolMeta("zhimai_flow_read"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return sanitizeCaseView(
            await flows.readCase(runCtx.companyId, String(p.caseId ?? ""), {
              userId: caller.callerUserId || undefined,
              agentId: caller.callerAgentId || undefined,
              runId: caller.callerRunId || undefined,
              issueId: (runCtx as ToolRunContext & { issueId?: string }).issueId,
              roleKeys: caller.callerRoles,
              isAdmin: caller.callerIsAdmin,
            }),
          );
        }),
      );

      ctx.tools.register(
        "zhimai_flow_submit",
        toolMeta("zhimai_flow_submit"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return sanitizeCaseView(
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
              caller: {
                userId: caller.callerUserId || undefined,
                agentId: caller.callerAgentId || undefined,
                runId: caller.callerRunId || undefined,
                issueId: (runCtx as ToolRunContext & { issueId?: string }).issueId,
                roleKeys: caller.callerRoles,
                isAdmin: caller.callerIsAdmin,
              },
            }),
          );
        }),
      );

      ctx.tools.register(
        "zhimai_flow_deliver",
        toolMeta("zhimai_flow_deliver"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return sanitizeCaseView(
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
              caller: {
                userId: caller.callerUserId || undefined,
                agentId: caller.callerAgentId || undefined,
                roleKeys: caller.callerRoles,
                isAdmin: caller.callerIsAdmin,
              },
            }),
          );
        }),
      );

      ctx.tools.register(
        "zhimai_feishu_connect",
        toolMeta("zhimai_feishu_connect"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can configure Feishu knowledge sources.");
          }
          return feishu.connect(runCtx.companyId, {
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
          });
        }),
      );

      ctx.tools.register(
        "zhimai_feishu_sync",
        toolMeta("zhimai_feishu_sync"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return feishu.syncSource(runCtx.companyId, String(p.sourceId ?? ""), {
            acknowledgeReview: Boolean(p.acknowledgeReview),
            expectedContentHash:
              typeof p.expectedContentHash === "string" ? p.expectedContentHash : undefined,
            callerIsAdmin: caller.callerIsAdmin,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_source_list",
        toolMeta("zhimai_source_list"),
        wrap((p, runCtx) => protectSourceResult(async () => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return feishu.listReadableSources(runCtx.companyId, {
            callerIsAdmin: caller.callerIsAdmin,
            callerRoles: caller.callerRoles,
            query: typeof p.query === "string" ? p.query : undefined,
            limit: typeof p.limit === "number" ? p.limit : undefined,
          });
        })),
      );

      for (const name of ["zhimai_source_read", "zhimai_feishu_read"]) {
        ctx.tools.register(
          name,
          toolMeta(name),
          wrap((p, runCtx) => protectSourceResult(async () => {
            const caller = await resolveCallerContext(p, runCtx, governance);
            return feishu.readSource(runCtx.companyId, String(p.sourceId ?? "").trim(), undefined, {
              callerIsAdmin: caller.callerIsAdmin, callerRoles: caller.callerRoles,
            });
          })),
        );
      }

      ctx.tools.register(
        "zhimai_org_identity_register",
        toolMeta("zhimai_org_identity_register"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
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
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return governance.bootstrapAdmin(runCtx.companyId, {
            callerUserId: caller.callerUserId,
            callerIsAdmin: caller.callerIsAdmin,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_admin_handover",
        toolMeta("zhimai_admin_handover"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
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
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return entities.lookup(
            runCtx.companyId,
            {
              customer: typeof p.customer === "string" ? p.customer : undefined,
              order: typeof p.order === "string" ? p.order : undefined,
              product: typeof p.product === "string" ? p.product : undefined,
              session: typeof p.session === "string" ? p.session : undefined,
            },
            {
              roleKeys: caller.callerRoles,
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

      ctx.tools.register(
        "zhimai_member_role_grant",
        toolMeta("zhimai_member_role_grant"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can grant business roles.");
          }
          return governance.grantMemberRole(
            runCtx.companyId,
            String(p.userId ?? ""),
            String(p.roleKey ?? ""),
            caller.callerUserId || "admin",
          );
        }),
      );

      ctx.tools.register(
        "zhimai_member_role_revoke",
        toolMeta("zhimai_member_role_revoke"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can revoke business roles.");
          }
          return governance.revokeMemberRole(
            runCtx.companyId,
            String(p.userId ?? ""),
            String(p.roleKey ?? ""),
          );
        }),
      );

      ctx.tools.register(
        "zhimai_member_role_list",
        toolMeta("zhimai_member_role_list"),
        wrap(async (p, runCtx) =>
          governance.listMemberRoles(
            runCtx.companyId,
            typeof p.userId === "string" ? p.userId : undefined,
          ),
        ),
      );

      ctx.tools.register(
        "zhimai_org_identity_manage",
        toolMeta("zhimai_org_identity_manage"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can manage org AI identities.");
          }
          const action = String(p.action ?? "");
          const roleKey = String(p.roleKey ?? "");
          if (action === "pause") return governance.setIdentityStatus(runCtx.companyId, roleKey, "paused");
          if (action === "resume") return governance.setIdentityStatus(runCtx.companyId, roleKey, "active");
          if (action === "unbind") return governance.unbindIdentity(runCtx.companyId, roleKey);
          if (action === "handover") {
            return governance.handoverIdentity(runCtx.companyId, roleKey, String(p.toAgentId ?? ""));
          }
          throw new Error(`Unsupported org identity action: ${action}`);
        }),
      );

      ctx.tools.register(
        "zhimai_flow_toggle",
        toolMeta("zhimai_flow_toggle"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin) {
            throw new Error("Only an authenticated company administrator can update flow definition policy.");
          }
          return flows.toggleDefinition(runCtx.companyId, String(p.definitionId ?? ""), {
            enabled: typeof p.enabled === "boolean" ? p.enabled : undefined,
            requireSource: typeof p.requireSource === "boolean" ? p.requireSource : undefined,
          });
        }),
      );

      ctx.tools.register(
        "zhimai_flow_reorchestrate",
        toolMeta("zhimai_flow_reorchestrate"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          if (!caller.callerIsAdmin && caller.callerRoles.length === 0) {
            throw new Error("Only an active administrator or role member can retry orchestration.");
          }
          return flows.reorchestrateCase(runCtx.companyId, String(p.caseId ?? ""));
        }),
      );

      ctx.jobs.register(FEISHU_SYNC_JOB_KEY, async () => {
        await feishu.syncDue();
      });

      ctx.data.register("flows", async (params) => {
        const companyId = String(params.companyId ?? "").trim();
        if (!companyId) throw new Error("companyId is required");
        const listed = await flows.listFlows(companyId, {
          scene: typeof params.scene === "string" ? params.scene : undefined,
          state: typeof params.state === "string" ? params.state : undefined,
          limit: typeof params.limit === "number" ? params.limit : undefined,
        });
        return {
          definitions: listed.definitions,
          cases: listed.cases.map(sanitizeCaseSummary),
        };
      });

      ctx.data.register("flow-detail", async (params) => {
        const companyId = String(params.companyId ?? "").trim();
        const caseId = String(params.caseId ?? "").trim();
        if (!companyId) throw new Error("companyId is required");
        if (!caseId) throw new Error("caseId is required");
        const view = await flows.readCase(companyId, caseId);
        // Strictly desensitized projection — omit draftContext for read-only UI inspection.
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
        };
      });

      ctx.data.register("events", async (params) => {
        const companyId = String(params.companyId ?? "").trim();
        if (!companyId) throw new Error("companyId is required");
        return events.poll(companyId, Number(params.afterSeq ?? 0), Number(params.limit ?? 50));
      });

      ctx.data.register("governance", async (params) => {
        const companyId = String(params.companyId ?? "").trim();
        if (!companyId) throw new Error("companyId is required");
        const [admins, identities, memberRoles, feishuSources] = await Promise.all([
          governance.listAdmins(companyId).catch(() => []),
          governance.listIdentities(companyId).catch(() => []),
          governance.listMemberRoles(companyId).catch(() => []),
          feishu.listSourcesMetadata(companyId).catch(() => null),
        ]);
        return { admins, identities, memberRoles, feishuSources: feishuSources ?? [], ...(feishuSources === null ? { feishuSourcesFailed: true } : {}) };
      });

      ctx.data.register("memories", async (params) => {
        const companyId = String(params.companyId ?? "").trim();
        if (!companyId) throw new Error("companyId is required");
        return memories.recall(companyId, {
          scene: typeof params.scene === "string" ? params.scene : undefined,
          query: typeof params.query === "string" ? params.query : undefined,
          roleKey: typeof params.roleKey === "string" ? params.roleKey : undefined,
          limit: typeof params.limit === "number" ? params.limit : 30,
        });
      });

      type BoardActorInput = {
        actor?: { type?: string; userId?: string | null; companyId?: string | null };
        companyId?: string | null;
      };

      const verifyBoardUserScope = (
        params: Record<string, unknown>,
        actorCtx: BoardActorInput | undefined,
        actionName: string,
      ): { companyId: string; userId: string } => {
        if (actorCtx?.actor?.type !== "user") {
          throw new Error(`Only an authenticated board user can execute ${actionName}.`);
        }
        const userId = actorCtx.actor.userId?.trim() ?? "";
        if (!userId) {
          throw new Error(`Verified userId is required for ${actionName}.`);
        }
        const hostCompanyId = (actorCtx.companyId ?? actorCtx.actor.companyId ?? "").trim();
        if (!hostCompanyId) {
          throw new Error(`Host-authorized companyId is required for ${actionName}.`);
        }
        const paramCompanyId = typeof params.companyId === "string" ? params.companyId.trim() : "";
        if (paramCompanyId && paramCompanyId !== hostCompanyId) {
          throw new Error(`Cross-company mismatch rejected for ${actionName}.`);
        }
        return { companyId: hostCompanyId, userId };
      };

      const assertBoardActionAdmin = async (
        params: Record<string, unknown>,
        actorCtx: BoardActorInput | undefined,
        actionName: string,
      ): Promise<{ companyId: string; userId: string }> => {
        const { companyId, userId } = verifyBoardUserScope(params, actorCtx, actionName);
        await governance.assertActiveAdmin(companyId, userId);
        return { companyId, userId };
      };

      /**
       * Resolve an authorized board flow actor: either an active governance admin OR a human
       * member explicitly granted at least one business role in `org_member_roles`.
       * Fails CLOSED for unassigned members and departing admins.
       */
      const resolveBoardFlowActor = async (
        params: Record<string, unknown>,
        actorCtx: BoardActorInput | undefined,
        actionName: string,
      ): Promise<{ companyId: string; userId: string; isAdmin: boolean; roleKeys: string[] }> => {
        const { companyId, userId } = verifyBoardUserScope(params, actorCtx, actionName);
        const isAdmin = await governance.isActiveAdmin(companyId, userId);
        let roleKeys: string[] = [];
        try {
          roleKeys = await governance.resolveUserRoles(companyId, userId);
        } catch {
          roleKeys = [];
        }
        if (!isAdmin && roleKeys.length === 0) {
          throw new Error(
            `User "${userId}" is not an active administrator or authorized role member of company ${companyId}`,
          );
        }
        return { companyId, userId, isAdmin, roleKeys };
      };

      const parseSafeEntityRefs = (raw: unknown): EntityRefs | undefined => {
        if (raw == null) return undefined;
        if (typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error("entityRefs must be an object");
        }
        const rec = raw as Record<string, unknown>;
        const out: EntityRefs = {};
        for (const key of ["customer", "order", "product", "session"] as const) {
          if (rec[key] == null) continue;
          if (typeof rec[key] !== "string") {
            throw new Error(`entityRefs.${key} must be a string`);
          }
          const trimmed = rec[key].trim();
          if (trimmed.length > 128) {
            throw new Error(`entityRefs.${key} must be <= 128 characters`);
          }
          if (trimmed) out[key] = trimmed;
        }
        return Object.keys(out).length > 0 ? out : undefined;
      };

      const parseSafeMaterials = (
        raw: unknown,
        rawInputText?: string,
      ): Record<string, string> | undefined => {
        const out: Record<string, string> = {};

        if (rawInputText) {
          const parsed = parseStructuredText(rawInputText);
          for (const [rawKey, rawVal] of Object.entries(parsed)) {
            const key = rawKey.trim();
            if (!key) continue;
            if (key.startsWith("__") || key.length > 64) {
              throw new Error(`Invalid material field name: "${key}"`);
            }
            const value = rawVal.trim();
            if (value.length > 500) {
              throw new Error(`Material "${key}" exceeds 500 characters`);
            }
            if (value) out[key] = value;
          }
        }

        if (raw != null) {
          if (typeof raw !== "object" || Array.isArray(raw)) {
            throw new Error("materials must be a key-value string object");
          }
          const entries = Object.entries(raw as Record<string, unknown>);
          if (entries.length > 64) {
            throw new Error("materials cannot exceed 64 fields");
          }
          for (const [rawKey, rawVal] of entries) {
            const key = rawKey.trim();
            if (!key) continue;
            if (key.startsWith("__") || key.length > 64) {
              throw new Error(`Invalid material field name: "${key}"`);
            }
            if (typeof rawVal !== "string") {
              throw new Error(`Material "${key}" must be a string`);
            }
            const value = rawVal.trim();
            if (value.length > 500) {
              throw new Error(`Material "${key}" exceeds 500 characters`);
            }
            if (value) out[key] = value;
          }
        }

        if (Object.keys(out).length > 64) {
          throw new Error("materials cannot exceed 64 fields");
        }
        return Object.keys(out).length > 0 ? out : undefined;
      };

      ctx.actions.register("flow-start", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-start");
        const scene = typeof params.scene === "string" ? params.scene.trim() : "";
        const version =
          typeof params.version === "string" && params.version.trim()
            ? params.version.trim()
            : undefined;
        const referenceSourceId =
          typeof params.referenceSourceId === "string" && params.referenceSourceId.trim()
            ? params.referenceSourceId.trim()
            : undefined;
        const inputText =
          typeof params.inputText === "string" && params.inputText.trim()
            ? params.inputText.trim()
            : undefined;
        const idempotencyKey =
          typeof params.idempotencyKey === "string" && params.idempotencyKey.trim()
            ? params.idempotencyKey.trim()
            : undefined;
        if (!scene || scene.length > 64) throw new Error("scene is required (1..64 characters)");
        if (version && version.length > 64) throw new Error("version must be <= 64 characters");
        if (referenceSourceId && referenceSourceId.length > 64) {
          throw new Error("referenceSourceId must be <= 64 characters");
        }
        if (inputText && inputText.length > 8000) {
          throw new Error("inputText must be <= 8000 characters");
        }
        if (idempotencyKey && idempotencyKey.length > 128) {
          throw new Error("idempotencyKey must be <= 128 characters");
        }
        const entityRefs = parseSafeEntityRefs(params.entityRefs);
        // Validate both `inputText` and `materials` through the unified cap/key guard (P1-4).
        const materials = isGanglion(scene) && inputText
          ? parseSafeMaterials({ 目标: inputText.replace(/^目标\s*[:：=＝]\s*/u, ""), ...obj(params.materials) })
          : parseSafeMaterials(params.materials, inputText);
        const view = await flows.startCase(companyId, {
          boardUserId: userId,
          scene,
          version,
          idempotencyKey,
          entityRefs,
          materials,
          referenceSourceId,
          createTrackingIssue: true,
          autoOrchestrate: true,
          auth: { roleKeys, isAdmin },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-supply", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-supply");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        const expectedRev = params.expectedRev;
        const inputText =
          typeof params.inputText === "string" && params.inputText.trim()
            ? params.inputText.trim()
            : undefined;
        const idempotencyKey =
          typeof params.idempotencyKey === "string" && params.idempotencyKey.trim()
            ? params.idempotencyKey.trim()
            : undefined;
        if (!caseId) throw new Error("caseId is required");
        if (typeof expectedRev !== "number" || !Number.isInteger(expectedRev) || expectedRev < 0) {
          throw new Error("expectedRev must be a non-negative integer");
        }
        if (inputText && inputText.length > 8000) {
          throw new Error("inputText must be <= 8000 characters");
        }
        if (idempotencyKey && idempotencyKey.length > 128) {
          throw new Error("idempotencyKey must be <= 128 characters");
        }
        const materials = parseSafeMaterials(params.materials, inputText);
        if (!materials) {
          throw new Error("Supply at least one structured material field (materials or key=value inputText).");
        }
        const view = await flows.submitStep(companyId, {
          caseId,
          expectedRev,
          action: "supply",
          materials,
          idempotencyKey,
          caller: {
            verifiedBoard: true,
            userId,
            roleKeys,
            isAdmin,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-confirm", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-confirm");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        const expectedRev = params.expectedRev;
        const decision = typeof params.decision === "string" ? params.decision.trim() : "";
        const proof = typeof params.proof === "string" ? params.proof.trim() : "";
        const idempotencyKey =
          typeof params.idempotencyKey === "string" ? params.idempotencyKey.trim() : undefined;
        if (!caseId) throw new Error("caseId is required");
        if (typeof expectedRev !== "number" || !Number.isInteger(expectedRev) || expectedRev < 0) {
          throw new Error("expectedRev must be a non-negative integer");
        }
        if (proof.length < 5 || proof.length > 2000) {
          throw new Error("proof must be 5..2000 characters");
        }
        const view = await flows.submitStep(companyId, {
          caseId,
          expectedRev,
          action: "confirm",
          decision,
          proof,
          idempotencyKey: idempotencyKey || undefined,
          caller: {
            verifiedBoard: true,
            userId,
            roleKeys,
            isAdmin,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-deliver", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-deliver");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        const expectedRev = params.expectedRev;
        const decision = typeof params.decision === "string" ? params.decision.trim() : "";
        const proof = typeof params.proof === "string" ? params.proof.trim() : "";
        const idempotencyKey =
          typeof params.idempotencyKey === "string" ? params.idempotencyKey.trim() : undefined;
        if (!caseId) throw new Error("caseId is required");
        if (typeof expectedRev !== "number" || !Number.isInteger(expectedRev) || expectedRev < 0) {
          throw new Error("expectedRev must be a non-negative integer");
        }
        if (proof.length < 5 || proof.length > 2000) {
          throw new Error("proof must be 5..2000 characters");
        }
        if (decision !== "accept" && decision !== "return") {
          throw new Error("decision must be accept or return");
        }
        const view = await flows.decideDelivery(companyId, {
          caseId,
          expectedRev,
          decision,
          proof,
          actor: userId,
          idempotencyKey: idempotencyKey || undefined,
          caller: {
            verifiedBoard: true,
            userId,
            roleKeys,
            isAdmin,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-draft", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-draft");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        const expectedRev = params.expectedRev;
        const draftText = typeof params.draftText === "string" ? params.draftText.trim() : "";
        const idempotencyKey =
          typeof params.idempotencyKey === "string" ? params.idempotencyKey.trim() : undefined;
        if (!caseId) throw new Error("caseId is required");
        if (typeof expectedRev !== "number" || !Number.isInteger(expectedRev) || expectedRev < 0) {
          throw new Error("expectedRev must be a non-negative integer");
        }
        if (draftText.length < 1 || draftText.length > 4000) {
          throw new Error("draftText must be 1..4000 characters");
        }
        const view = await flows.submitStep(companyId, {
          caseId,
          expectedRev,
          action: "draft",
          draftText,
          idempotencyKey: idempotencyKey || undefined,
          caller: { verifiedBoard: true, userId, roleKeys, isAdmin },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-stop", async (params, actorCtx) => {
        const { companyId, userId, isAdmin, roleKeys } = await resolveBoardFlowActor(params, actorCtx, "flow-stop");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        const expectedRev = params.expectedRev;
        const idempotencyKey =
          typeof params.idempotencyKey === "string" ? params.idempotencyKey.trim() : undefined;
        if (!caseId) throw new Error("caseId is required");
        if (typeof expectedRev !== "number" || !Number.isInteger(expectedRev) || expectedRev < 0) {
          throw new Error("expectedRev must be a non-negative integer");
        }
        const view = await flows.submitStep(companyId, {
          caseId,
          expectedRev,
          action: "stop",
          idempotencyKey: idempotencyKey || undefined,
          caller: { verifiedBoard: true, userId, roleKeys, isAdmin },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          ...(safe.ganglion ? { ganglion: safe.ganglion } : {}),
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-reorchestrate", async (params, actorCtx) => {
        const { companyId, userId, isAdmin } = await resolveBoardFlowActor(params, actorCtx, "flow-reorchestrate");
        const caseId = typeof params.caseId === "string" ? params.caseId.trim() : "";
        if (!caseId) throw new Error("caseId is required");
        return flows.reorchestrateCase(companyId, caseId, { userId, isAdmin });
      });

      ctx.actions.register("ganglion-save", async (params, actorCtx) => {
        const { companyId, userId } = await assertBoardActionAdmin(params, actorCtx, "ganglion-save");
        return flows.ganglions.save(companyId, userId, params);
      });

      ctx.actions.register("flow-toggle", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "flow-toggle");
        const definitionId = typeof params.definitionId === "string" ? params.definitionId.trim() : "";
        if (!definitionId) throw new Error("definitionId is required");
        return flows.toggleDefinition(companyId, definitionId, {
          enabled: typeof params.enabled === "boolean" ? params.enabled : undefined,
          requireSource: typeof params.requireSource === "boolean" ? params.requireSource : undefined,
        });
      });

      ctx.actions.register("member-role-set", async (params, actorCtx) => {
        const { companyId, userId: actorUserId } = await assertBoardActionAdmin(params, actorCtx, "member-role-set");
        const targetUserId = typeof params.userId === "string" ? params.userId.trim() : "";
        const roleKey = typeof params.roleKey === "string" ? params.roleKey.trim() : "";
        const action = params.action === "revoke" ? "revoke" : "grant";
        if (action === "revoke") {
          return governance.revokeMemberRole(companyId, targetUserId, roleKey);
        }
        return governance.grantMemberRole(companyId, targetUserId, roleKey, actorUserId);
      });

      ctx.actions.register("identity-manage", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "identity-manage");
        const roleKey = typeof params.roleKey === "string" ? params.roleKey.trim() : "";
        const action = typeof params.action === "string" ? params.action.trim() : "";
        if (action === "pause") return governance.setIdentityStatus(companyId, roleKey, "paused");
        if (action === "resume") return governance.setIdentityStatus(companyId, roleKey, "active");
        if (action === "unbind") return governance.unbindIdentity(companyId, roleKey);
        if (action === "handover") {
          return governance.handoverIdentity(companyId, roleKey, String(params.toAgentId ?? ""));
        }
        throw new Error(`Unsupported identity action: ${action}`);
      });

      ctx.actions.register("admin-bootstrap", async (params, actorCtx) => {
        const { companyId, userId } = verifyBoardUserScope(params, actorCtx, "admin-bootstrap");
        if (params.__hostBoardIsCompanyAdmin !== true) {
          throw new Error("Only a verified company owner/admin or instance admin can bootstrap org governance.");
        }
        return governance.bootstrapAdmin(companyId, {
          callerUserId: userId,
          callerIsAdmin: true,
        });
      });

      ctx.actions.register("flow-install", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "flow-install");
        const version = typeof params.version === "string" ? params.version.trim() : "";
        const plans = Array.isArray(params.plans) ? (params.plans as FlowDefinitionSpec[]) : [];
        if (!version) throw new Error("version is required");
        if (plans.length === 0) throw new Error("plans must be a non-empty array");
        return flows.installDefinitions(companyId, version, plans);
      });

      ctx.actions.register("identity-register", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "identity-register");
        return governance.registerIdentity(companyId, {
          roleKey: String(params.roleKey ?? ""),
          displayName: String(params.displayName ?? ""),
          agentId: typeof params.agentId === "string" && params.agentId.trim() ? params.agentId.trim() : null,
        });
      });

      // The data channel has no verified caller. Keep all source bodies on the action channel.
      ctx.actions.register("source-read", async (params, actorCtx) => {
        const { companyId, userId } = verifyBoardUserScope(params, actorCtx, "source-read");
        return protectSourceResult(async () => {
          const callerIsAdmin = await governance.isActiveAdmin(companyId, userId);
          const callerRoles = callerIsAdmin ? [] : await governance.resolveUserRoles(companyId, userId);
          if (!callerIsAdmin && !callerRoles.length) {
            throw new SourceError("Only an active administrator or authorized role member can read business sources.");
          }
          return feishu.readSource(companyId, String(params.sourceId ?? "").trim(), undefined, { callerIsAdmin, callerRoles });
        });
      });

      ctx.actions.register("source-save", async (params, actorCtx) => {
        const { companyId, userId } = verifyBoardUserScope(params, actorCtx, "source-save");
        return protectSourceResult(async () => {
          if (!await governance.isActiveAdmin(companyId, userId)) {
            throw new SourceError("Only an active administrator can save business sources.");
          }
          return feishu.saveManualSource(companyId, userId, params);
        });
      });

      ctx.actions.register("feishu-connect", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "feishu-connect");
        return feishu.connect(companyId, {
          sourceKey: String(params.sourceKey ?? ""),
          sourceType: String(params.sourceType ?? "") as FeishuSourceType,
          region:
            params.region === "intl"
              ? ("intl" as FeishuRegion)
              : params.region === "cn"
                ? ("cn" as FeishuRegion)
                : undefined,
          title: typeof params.title === "string" ? params.title : undefined,
          token: String(params.token ?? ""),
          tableId: typeof params.tableId === "string" ? params.tableId : undefined,
          recordId: typeof params.recordId === "string" ? params.recordId : undefined,
          viewId: typeof params.viewId === "string" ? params.viewId : undefined,
          appIdSecretRef: params.appIdSecretRef,
          appSecretRef: params.appSecretRef,
          grants: Array.isArray(params.grants) ? params.grants.map(String) : undefined,
          syncToWiki: Boolean(params.syncToWiki),
        });
      });

      ctx.actions.register("memory-record", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "memory-record");
        const scene = typeof params.scene === "string" ? params.scene.trim() : "";
        const summary = typeof params.summary === "string" ? params.summary.trim() : "";
        const rationale = typeof params.rationale === "string" ? params.rationale.trim() : "";
        if (!scene || !summary) throw new Error("scene and summary are required");
        if (detectSensitiveLeak(summary) || detectSensitiveLeak(rationale)) {
          throw new Error("Memory content blocked by sensitive data guard; sanitize before recording.");
        }
        return memories.record(companyId, {
          scene,
          roleKey: typeof params.roleKey === "string" && params.roleKey.trim() ? params.roleKey.trim() : "org",
          entityRefs: parseSafeEntityRefs(params.entityRefs),
          summary,
          rationale,
        });
      });

      ctx.actions.register("memory-supersede", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "memory-supersede");
        const memoryId = typeof params.memoryId === "string" ? params.memoryId.trim() : "";
        if (!memoryId) throw new Error("memoryId is required");
        const superseded = await memories.supersede(companyId, memoryId);
        return { superseded, id: memoryId };
      });

      ctx.actions.register("feishu-sync-due", async (params, actorCtx) => {
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "feishu-sync-due");
        const results = await feishu.syncDue(companyId);
        return { syncedCount: results.length };
      });
    },
  });
}

const plugin = createZhimaiOrgPlugin();

export default plugin;

runWorker(plugin, import.meta.url);
