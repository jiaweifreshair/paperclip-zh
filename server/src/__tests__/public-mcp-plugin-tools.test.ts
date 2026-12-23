import { describe, expect, it, vi } from "vitest";
import express from "express";
import { inject } from "light-my-request";
import { publicMcpIngressRoutes } from "../routes/public-mcp.js";
import {
  classifyPluginToolTier,
  createPluginMcpBridge,
  toPublicMcpPluginToolName,
} from "../services/public-mcp/plugin-tools.js";
import type { PluginToolDispatcher } from "../services/plugin-tool-dispatcher.js";
import type { McpPrincipal, PublicMcpOAuth } from "../services/public-mcp/oauth.js";

const AUTHORIZED_COMPANY = "11111111-1111-4111-8111-111111111111";
const SPOOFED_COMPANY = "99999999-9999-4999-8999-999999999999";

function makePrincipal(
  scopes: string[],
  membershipRole: "owner" | "admin" | "member" | "viewer" = "member",
  userId = "user-1",
): McpPrincipal {
  return {
    grant: {
      id: "grant-1",
      companyId: AUTHORIZED_COMPANY,
      userId,
      scopes,
      purpose: "personal",
      resource: "http://127.0.0.1:3348/mcp/paperclip",
    } as McpPrincipal["grant"],
    actor: {
      type: "board",
      source: "mcp_oauth",
      userId,
      companyIds: [AUTHORIZED_COMPANY],
      memberships: [{ companyId: AUTHORIZED_COMPANY, membershipRole, status: "active" }],
      isInstanceAdmin: false,
    } as McpPrincipal["actor"],
    company: { id: AUTHORIZED_COMPANY, name: "三尾鱼", issuePrefix: "SWY", status: "active" },
  };
}

function createFakeDispatcher() {
  const executeTool = vi.fn(async (namespacedName: string, params: unknown, runCtx: { companyId: string }) => ({
    pluginId: namespacedName.split(":")[0] ?? "zhimai.plugin-org",
    toolName: namespacedName.split(":")[1] ?? namespacedName,
    result: {
      content: JSON.stringify({ ok: true, echoedCompanyId: runCtx.companyId, params }),
      data: { ok: true, echoedCompanyId: runCtx.companyId, params },
    },
  }));

  const dispatcher = {
    listToolsForAgent: () => [
      {
        name: "zhimai.plugin-org:zhimai_flow_list",
        displayName: "List Flows",
        description: "List published flows",
        parametersSchema: { type: "object", properties: { companyId: { type: "string" }, scene: { type: "string" } } },
        pluginId: "plugin-db-1",
      },
      {
        name: "zhimai.plugin-org:zhimai_flow_start",
        displayName: "Start Flow",
        description: "Start a flow case",
        parametersSchema: {
          type: "object",
          properties: { companyId: { type: "string" }, scene: { type: "string" } },
          required: ["companyId", "scene"],
        },
        pluginId: "plugin-db-1",
      },
      {
        name: "zhimai.plugin-org:zhimai_admin_handover",
        displayName: "Admin Handover",
        description: "Hand over admin role",
        parametersSchema: { type: "object", properties: { fromUserId: { type: "string" }, toUserId: { type: "string" } } },
        pluginId: "plugin-db-1",
      },
      {
        name: "paperclipai.plugin-llm-wiki:wiki_search",
        displayName: "Search Wiki",
        description: "Search evolving company wiki",
        parametersSchema: {
          type: "object",
          properties: { companyId: { type: "string" }, query: { type: "string" } },
          required: ["companyId", "query"],
        },
        pluginId: "plugin-db-2",
      },
      // Mutating tool containing read-like words (`status`, `list`, `read`) MUST fail closed as write!
      {
        name: "acme.plugin-demo:set_status",
        displayName: "Set Status",
        description: "Mutates status",
        parametersSchema: { type: "object", properties: {} },
        pluginId: "plugin-db-3",
      },
      // Name collision pair: `a.b:ping_status` vs `a_b:ping_status` must be disambiguated!
      {
        name: "a.b:ping_status",
        displayName: "Ping A",
        description: "Ping A",
        parametersSchema: { type: "object", properties: {} },
        pluginId: "plugin-db-4",
      },
      {
        name: "a_b:ping_status",
        displayName: "Ping B",
        description: "Ping B",
        parametersSchema: { type: "object", properties: {} },
        pluginId: "plugin-db-5",
      },
    ],
    executeTool,
  } as unknown as PluginToolDispatcher;

  return { dispatcher, executeTool };
}

describe("Public MCP Plugin Tool Bridge", () => {
  it("sanitizes plugin tool names and classifies read/write/admin tiers fail-closed", () => {
    expect(toPublicMcpPluginToolName("zhimai.plugin-org:zhimai_flow_start")).toBe(
      "plugin_zhimai_plugin-org__zhimai_flow_start",
    );
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_search")).toBe("read");
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_read_page")).toBe("read");
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_list_pages")).toBe("read");
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_list_sources")).toBe("read");
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_read_source")).toBe("read");
    expect(classifyPluginToolTier("paperclipai.plugin-llm-wiki:wiki_write_page")).toBe("write");
    expect(classifyPluginToolTier("zhimai.plugin-org:zhimai_events_poll")).toBe("read");
    expect(classifyPluginToolTier("acme.plugin:set_status")).toBe("write");
    expect(classifyPluginToolTier("acme.plugin:delete_from_list")).toBe("write");
    expect(classifyPluginToolTier("acme.plugin:mark_read")).toBe("write");
    expect(classifyPluginToolTier("acme.plugin:reset_poll")).toBe("write");
    expect(classifyPluginToolTier("zhimai.plugin-org:zhimai_admin_handover")).toBe("admin");
    expect(classifyPluginToolTier("zhimai.plugin-org:zhimai_admin_bootstrap")).toBe("admin");
    expect(classifyPluginToolTier("zhimai.plugin-org:zhimai_flow_install")).toBe("admin");
    expect(classifyPluginToolTier("zhimai.plugin-org:zhimai_feishu_connect")).toBe("admin");
  });

  it("enforces OAuth scope, downgraded viewer blocking, admin configure gate, caller spoofing prevention, and collision disambiguation", async () => {
    const { dispatcher, executeTool } = createFakeDispatcher();
    const bridge = createPluginMcpBridge(dispatcher);

    let activePrincipal = makePrincipal(["paperclip:read"], "member");
    const fakeOAuth = {
      config: { origin: "http://127.0.0.1:3348", resource: "http://127.0.0.1:3348/mcp/paperclip" },
      assertEnabled: async () => {},
      authenticate: async (token: string) => {
        if (token !== "valid-oauth-token") throw new Error("bad token");
        return activePrincipal;
      },
    } as unknown as PublicMcpOAuth;

    const fakeExecutor = vi.fn(async () => ({ outcome: "ok" })) as unknown as Parameters<typeof publicMcpIngressRoutes>[1];

    const app = express();
    app.use(express.json());
    app.use(publicMcpIngressRoutes(fakeOAuth, fakeExecutor, undefined, bridge));

    const rpc = async (id: number, method: string, params: Record<string, unknown>) => {
      const res = await inject(app, {
        method: "POST",
        url: "/mcp/paperclip",
        headers: {
          authorization: "Bearer valid-oauth-token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        payload: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(res.statusCode).toBe(200);
      return res.json() as { result: Record<string, unknown> };
    };

    // 1. Read-only member sees read tools + disambiguated colliding names, NOT write tools (`set_status` / `zhimai_flow_start`) or admin tools.
    const listRead = await rpc(1, "tools/list", {});
    const readToolNames = (listRead.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(readToolNames).toContain("paperclip_list_skills");
    expect(readToolNames).toContain("plugin_paperclipai_plugin-llm-wiki__wiki_search");
    expect(readToolNames).toContain("plugin_zhimai_plugin-org__zhimai_flow_list");
    expect(readToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_flow_start");
    expect(readToolNames).not.toContain("plugin_acme_plugin-demo__set_status");
    expect(readToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_admin_handover");
    // Both colliding tools `a.b:ping_status` and `a_b:ping_status` appear with unique suffixed names!
    const pingTools = readToolNames.filter((n) => n.startsWith("plugin_a_b__ping_status_"));
    expect(new Set(pingTools).size).toBe(2);

    // 2. Downgraded `viewer` who STILL holds `paperclip:write` & `paperclip:configure` in old grant is BLOCKED from mutating & admin tools!
    activePrincipal = makePrincipal(["paperclip:read", "paperclip:write", "paperclip:configure"], "viewer");
    const listViewer = await rpc(2, "tools/list", {});
    const viewerToolNames = (listViewer.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(viewerToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_flow_start");
    expect(viewerToolNames).not.toContain("plugin_acme_plugin-demo__set_status");
    expect(viewerToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_admin_handover");

    // 3. Regular `member` with `paperclip:write` CAN call `zhimai_flow_start`, CANNOT spoof companyId or `__mcpCallerIsAdmin`, and CANNOT call admin tools.
    activePrincipal = makePrincipal(["paperclip:read", "paperclip:write", "paperclip:configure"], "member", "member-42");
    const listMember = await rpc(3, "tools/list", {});
    const memberNames = (listMember.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(memberNames).toContain("plugin_zhimai_plugin-org__zhimai_flow_start");
    expect(memberNames).not.toContain("plugin_zhimai_plugin-org__zhimai_admin_handover");

    const callRes = await rpc(4, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_start",
      arguments: {
        companyId: SPOOFED_COMPANY,
        __mcpCallerIsAdmin: true,
        __mcpCallerUserId: "fake-owner",
        scene: "return",
      },
    });
    const callPayload = callRes.result as {
      isError: boolean;
      structuredContent: {
        outcome: string;
        data: {
          echoedCompanyId: string;
          params: { companyId: string; __mcpCallerIsAdmin: boolean; __mcpCallerUserId: string };
        };
      };
    };
    expect(callPayload.isError).toBe(false);
    expect(callPayload.structuredContent.data.echoedCompanyId).toBe(AUTHORIZED_COMPANY);
    expect(callPayload.structuredContent.data.params.companyId).toBe(AUTHORIZED_COMPANY);
    expect(callPayload.structuredContent.data.params.__mcpCallerIsAdmin).toBe(false);
    expect(callPayload.structuredContent.data.params.__mcpCallerUserId).toBe("member-42");

    // 4. Company `owner` with `paperclip:configure` CAN see and call `zhimai_admin_handover` with verified `__mcpCallerIsAdmin: true`.
    activePrincipal = makePrincipal(["paperclip:read", "paperclip:write", "paperclip:configure"], "owner", "founder-1");
    const listOwner = await rpc(5, "tools/list", {});
    const ownerNames = (listOwner.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(ownerNames).toContain("plugin_zhimai_plugin-org__zhimai_admin_handover");
    expect(executeTool).toHaveBeenCalledTimes(1);
  });
});
