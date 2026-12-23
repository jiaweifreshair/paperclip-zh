import { definePlugin, runWorker, type PluginContext, type ToolResult, type ToolRunContext } from "@paperclipai/plugin-sdk";
import manifest, { FEISHU_SYNC_JOB_KEY } from "./manifest.js";
import {
  FlowEngine,
  sanitizeCaseSummary,
  sanitizeCaseView,
  type FlowDefinitionSpec,
} from "./flows/engine.js";
import { parseStructuredText } from "./flows/calculators.js";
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
  callerRoles: string[];
  callerIsAdmin: boolean;
};

async function resolveCallerContext(
  p: Record<string, unknown>,
  runCtx: ToolRunContext,
  governance: OrgGovernanceService,
): Promise<ResolvedCaller> {
  const agentId = runCtx.agentId?.trim() ?? "";
  // Security invariant (P0-1 / P0-2): When invoked by an AI agent (non-empty `runCtx.agentId`),
  // NEVER trust `__mcpCaller*` keys or self-asserted `roleKey`; resolve authoritative company
  // roles strictly from `org_identities` mapped to `runCtx.agentId`.
  if (agentId) {
    const roles = await governance.resolveAgentRoles(runCtx.companyId, agentId);
    return {
      callerUserId: "",
      callerAgentId: agentId,
      callerRoles: roles,
      callerIsAdmin: false,
    };
  }
  const callerRole = typeof p.__mcpCallerRole === "string" ? p.__mcpCallerRole.trim() : "";
  return {
    callerUserId: typeof p.__mcpCallerUserId === "string" ? p.__mcpCallerUserId.trim() : "",
    callerAgentId: "",
    callerRoles: callerRole ? [callerRole] : [],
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
        wrap(async (p, runCtx) => sanitizeCaseView(await flows.readCase(runCtx.companyId, String(p.caseId ?? "")))),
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
        "zhimai_feishu_read",
        toolMeta("zhimai_feishu_read"),
        wrap(async (p, runCtx) => {
          const caller = await resolveCallerContext(p, runCtx, governance);
          return feishu.readSource(
            runCtx.companyId,
            String(p.sourceId ?? ""),
            undefined,
            { callerIsAdmin: caller.callerIsAdmin, callerRoles: caller.callerRoles },
          );
        }),
      );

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

      const assertBoardActionAdmin = async (
        params: Record<string, unknown>,
        actorCtx: { actor?: { type?: string; userId?: string | null; companyId?: string | null }; companyId?: string | null } | undefined,
        actionName: string,
      ): Promise<{ companyId: string; userId: string }> => {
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
        const companyId = hostCompanyId;
        await governance.assertActiveAdmin(companyId, userId);
        return { companyId, userId };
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
        const { companyId } = await assertBoardActionAdmin(params, actorCtx, "flow-start");
        const scene = typeof params.scene === "string" ? params.scene.trim() : "";
        const version =
          typeof params.version === "string" && params.version.trim()
            ? params.version.trim()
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
        if (inputText && inputText.length > 8000) {
          throw new Error("inputText must be <= 8000 characters");
        }
        if (idempotencyKey && idempotencyKey.length > 128) {
          throw new Error("idempotencyKey must be <= 128 characters");
        }
        const entityRefs = parseSafeEntityRefs(params.entityRefs);
        // Validate both `inputText` and `materials` through the unified cap/key guard (P1-4).
        const materials = parseSafeMaterials(params.materials, inputText);
        const view = await flows.startCase(companyId, {
          scene,
          version,
          idempotencyKey,
          entityRefs,
          materials,
          createTrackingIssue: true,
          autoOrchestrate: true,
          auth: { roleKeys: [], isAdmin: true },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-supply", async (params, actorCtx) => {
        const { companyId, userId } = await assertBoardActionAdmin(params, actorCtx, "flow-supply");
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
            userId,
            isAdmin: true,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-confirm", async (params, actorCtx) => {
        const { companyId, userId } = await assertBoardActionAdmin(params, actorCtx, "flow-confirm");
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
            userId,
            isAdmin: true,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
      });

      ctx.actions.register("flow-deliver", async (params, actorCtx) => {
        const { companyId, userId } = await assertBoardActionAdmin(params, actorCtx, "flow-deliver");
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
            userId,
            isAdmin: true,
          },
        });
        const safe = sanitizeCaseView(view);
        return {
          case: safe.case,
          currentStep: safe.currentStep,
          latestHandoff: safe.latestHandoff,
          steps: safe.steps,
          ...(safe.idempotentReplay ? { idempotentReplay: true } : {}),
        };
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
