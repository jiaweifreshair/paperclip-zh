import { createHash } from "node:crypto";
import type { PluginToolDispatcher } from "../plugin-tool-dispatcher.js";
import type { PublicMcpToolExtension } from "./dot-runner.js";
import type { McpPrincipal } from "./oauth.js";

/**
 * Expose enabled Paperclip plugin tools (e.g. `plugin-llm-wiki`, `zhimai.plugin-org`)
 * on Paperclip's native OAuth 2.1 Streamable HTTP `/mcp/paperclip` endpoint.
 *
 * Security invariants:
 * - Every call runs strictly under `principal.grant.companyId`; any caller-supplied
 *   `companyId` or internal `__mcpCaller*` keys are stripped and overwritten with
 *   host-verified OAuth principal attributes.
 * - Downgraded `viewer` memberships are blocked from all mutating and admin tools
 *   even if an existing grant still carries `paperclip:write` or `paperclip:configure`.
 * - Read-only classification fails CLOSED: any tool containing a mutation verb or not
 *   ending in an explicit read verb requires `paperclip:write` (or `paperclip:configure`
 *   + company admin membership for administrative governance tools).
 * - Tool names are sanitized to `/^[A-Za-z0-9_-]{1,128}$/` with deterministic collision
 *   suffixes so two plugins can never silently overwrite one another.
 */

const ADMIN_TOOL_SUFFIX_RE =
  /(?:^|_|-)(?:admin_handover|admin_bootstrap|org_identity_register|org_identity_manage|member_role_grant|member_role_revoke|feishu_connect|flow_install|flow_toggle)$/i;

const MUTATION_VERB_RE =
  /(?:^|_|-)(?:set|update|create|delete|remove|write|edit|patch|put|post|install|start|submit|deliver|connect|sync|register|handover|bootstrap|reset|revoke|approve|reject|stop|clear|mark|ingest|lint|refresh|upsert|append|archive|disable|enable)(?:$|_|-)/i;

const READ_ONLY_VERB_RE =
  /(?:^|_|-)(?:list|read|get|search|query|status|overview|inspect|check|find|backlinks|lookup|recall|poll)(?:$|_|-)/i;

export type PluginToolTier = "read" | "write" | "admin";

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
}

export function toPublicMcpPluginToolName(namespacedName: string): string {
  const idx = namespacedName.indexOf(":");
  if (idx <= 0) return `plugin_${sanitizeSegment(namespacedName)}`.slice(0, 128);
  const pluginKey = sanitizeSegment(namespacedName.slice(0, idx));
  const toolName = sanitizeSegment(namespacedName.slice(idx + 1));
  return `plugin_${pluginKey}__${toolName}`.slice(0, 128);
}

export function classifyPluginToolTier(namespacedName: string): PluginToolTier {
  const idx = namespacedName.indexOf(":");
  const bare = idx >= 0 ? namespacedName.slice(idx + 1) : namespacedName;
  if (ADMIN_TOOL_SUFFIX_RE.test(bare)) return "admin";
  if (MUTATION_VERB_RE.test(bare)) return "write";
  if (READ_ONLY_VERB_RE.test(bare)) return "read";
  return "write";
}

function stripReservedArgsFromSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const cloned: Record<string, unknown> = { ...schema };
  if (cloned.properties && typeof cloned.properties === "object" && !Array.isArray(cloned.properties)) {
    const props = { ...(cloned.properties as Record<string, unknown>) };
    delete props.companyId;
    cloned.properties = props;
  }
  if (Array.isArray(cloned.required)) {
    cloned.required = cloned.required.filter((k) => k !== "companyId");
  }
  return cloned;
}

function principalPermissions(principal: McpPrincipal) {
  const membershipRole = principal.actor.memberships?.[0]?.membershipRole;
  const isViewer = membershipRole === "viewer";
  const isAdmin =
    Boolean(principal.actor.isInstanceAdmin) ||
    membershipRole === "owner" ||
    membershipRole === "admin";
  const canRead = principal.grant.scopes.includes("paperclip:read");
  const canWrite = !isViewer && principal.grant.scopes.includes("paperclip:write");
  const canAdmin = !isViewer && isAdmin && principal.grant.scopes.includes("paperclip:configure");
  return { membershipRole: membershipRole ?? "", isViewer, isAdmin, canRead, canWrite, canAdmin };
}

function canInvokeTier(
  tier: PluginToolTier,
  perms: ReturnType<typeof principalPermissions>,
): { ok: true } | { ok: false; error: string } {
  if (tier === "read") {
    return perms.canRead
      ? { ok: true }
      : { ok: false, error: "Missing required scope: paperclip:read" };
  }
  if (tier === "admin") {
    if (perms.isViewer || !perms.isAdmin) {
      return { ok: false, error: "Company administrator membership is required for this tool." };
    }
    return perms.canAdmin
      ? { ok: true }
      : { ok: false, error: "Missing required scope: paperclip:configure" };
  }
  if (perms.isViewer) {
    return { ok: false, error: "Viewer membership cannot invoke mutating plugin tools." };
  }
  return perms.canWrite
    ? { ok: true }
    : { ok: false, error: "Missing required scope: paperclip:write" };
}

export function createPluginMcpBridge(
  toolDispatcher: PluginToolDispatcher,
): PublicMcpToolExtension {
  function resolveMap() {
    const descriptors = toolDispatcher.listToolsForAgent();
    const baseCounts = new Map<string, number>();
    for (const tool of descriptors) {
      const base = toPublicMcpPluginToolName(tool.name);
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }

    const byPublicName = new Map<
      string,
      {
        publicName: string;
        namespacedName: string;
        tier: PluginToolTier;
        description: string;
        parametersSchema: Record<string, unknown>;
      }
    >();

    for (const tool of descriptors) {
      const base = toPublicMcpPluginToolName(tool.name);
      let publicName = base;
      if ((baseCounts.get(base) ?? 0) > 1 || byPublicName.has(publicName)) {
        const suffix = createHash("sha256").update(tool.name).digest("hex").slice(0, 6);
        publicName = `${base.slice(0, 121)}_${suffix}`;
      }
      byPublicName.set(publicName, {
        publicName,
        namespacedName: tool.name,
        tier: classifyPluginToolTier(tool.name),
        description: tool.description,
        parametersSchema: tool.parametersSchema,
      });
    }
    return { byPublicName };
  }

  return {
    async listTools(principal: McpPrincipal) {
      const perms = principalPermissions(principal);
      if (!perms.canRead && !perms.canWrite && !perms.canAdmin) return [];

      const { byPublicName } = resolveMap();
      const exposed = [];
      for (const entry of byPublicName.values()) {
        if (!canInvokeTier(entry.tier, perms).ok) continue;
        const readOnly = entry.tier === "read";
        exposed.push({
          name: entry.publicName,
          description: `[Plugin ${entry.namespacedName}] ${entry.description}`,
          inputSchema: stripReservedArgsFromSchema(entry.parametersSchema),
          annotations: {
            readOnlyHint: readOnly,
            destructiveHint: entry.tier === "admin",
            idempotentHint: readOnly,
            openWorldHint: !readOnly,
          },
        });
      }
      return exposed;
    },

    async callTool(principal: McpPrincipal, name: string, args: unknown) {
      const { byPublicName } = resolveMap();
      const entry = byPublicName.get(name);
      if (!entry) {
        return { outcome: "rejected", error: `Unknown plugin tool: ${name}` };
      }
      const perms = principalPermissions(principal);
      const authCheck = canInvokeTier(entry.tier, perms);
      if (!authCheck.ok) {
        return { outcome: "rejected", error: authCheck.error };
      }

      const rawArgs =
        args && typeof args === "object" && !Array.isArray(args)
          ? { ...(args as Record<string, unknown>) }
          : {};
      // Strip any caller-spoofed internal metadata keys before injecting host-verified identity.
      for (const key of Object.keys(rawArgs)) {
        if (key.startsWith("__mcpCaller")) delete rawArgs[key];
      }
      const safeArgs: Record<string, unknown> = {
        ...rawArgs,
        companyId: principal.grant.companyId,
        __mcpCallerUserId: principal.actor.userId ?? principal.grant.userId ?? "",
        __mcpCallerRole: perms.membershipRole,
        __mcpCallerIsAdmin: perms.isAdmin,
      };

      try {
        const exec = await toolDispatcher.executeTool(entry.namespacedName, safeArgs, {
          companyId: principal.grant.companyId,
          agentId: "",
          runId: "",
          projectId: "",
        });
        if (exec.result.error) {
          return {
            outcome: "rejected",
            pluginId: exec.pluginId,
            tool: exec.toolName,
            error: exec.result.error,
          };
        }
        return {
          outcome: "ok",
          pluginId: exec.pluginId,
          tool: exec.toolName,
          data: exec.result.data ?? exec.result.content ?? null,
        };
      } catch (err) {
        return {
          outcome: "rejected",
          error: err instanceof Error ? err.message : "Plugin tool execution failed.",
        };
      }
    },
  };
}
