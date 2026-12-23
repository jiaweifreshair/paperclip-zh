#!/usr/bin/env node
/**
 * Register Paperclip-zh's native OAuth 2.1 `/mcp/paperclip` server (and optionally
 * official Feishu `@larksuiteoapi/lark-mcp` Streamable HTTP server) on a Nuphos team
 * using Nuphos's native `POST /teams/:teamId/mcp-servers` endpoint (zero Nuphos core changes).
 *
 * Usage (Paperclip org brain + optional official Feishu MCP):
 *   NUPHOS_API_URL=http://127.0.0.1:3000 \
 *   NUPHOS_TOKEN=<admin-session-token> \
 *   NUPHOS_TEAM_ID=<team-id> \
 *   PAPERCLIP_MCP_URL=https://org.example.com/mcp/paperclip \
 *   FEISHU_MCP_URL=https://feishu-mcp.example.com/mcp \
 *   FEISHU_MCP_BEARER_TOKEN=<reverse-proxy-bearer-token> \
 *   node deploy/connect-nuphos-mcp.mjs
 */

const apiUrl = (process.env.NUPHOS_API_URL ?? "").replace(/\/+$/, "");
const token = process.env.NUPHOS_TOKEN ?? "";
const teamId = process.env.NUPHOS_TEAM_ID ?? "";
const paperclipMcpUrl = (process.env.PAPERCLIP_MCP_URL ?? "").replace(/\/+$/, "");
const serverName = (process.env.MCP_SERVER_NAME ?? "paperclip-org").trim();
const scopes = (
  process.env.MCP_SCOPES ?? "paperclip:read,paperclip:write,paperclip:configure,offline_access"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const feishuMcpUrl = (process.env.FEISHU_MCP_URL ?? "").replace(/\/+$/, "");
const feishuServerName = (process.env.FEISHU_MCP_SERVER_NAME ?? "feishu-official").trim();
const rawFeishuAuthType = (process.env.FEISHU_MCP_AUTH_TYPE ?? "headers").trim();
if (rawFeishuAuthType !== "headers" && rawFeishuAuthType !== "oauth") {
  console.error(
    `Invalid FEISHU_MCP_AUTH_TYPE="${rawFeishuAuthType}". Expected "headers" or "oauth".`,
  );
  process.exit(1);
}
const feishuAuthType = rawFeishuAuthType;
const feishuBearerToken = (process.env.FEISHU_MCP_BEARER_TOKEN ?? "").trim();
const feishuScopes = (process.env.FEISHU_MCP_SCOPES ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

if (!apiUrl || !token || !teamId || (!paperclipMcpUrl && !feishuMcpUrl)) {
  console.error(
    "Missing env vars. Required: NUPHOS_API_URL, NUPHOS_TOKEN, NUPHOS_TEAM_ID, and at least one of PAPERCLIP_MCP_URL or FEISHU_MCP_URL.",
  );
  process.exit(1);
}
if (paperclipMcpUrl && feishuMcpUrl && serverName.toLowerCase() === feishuServerName.toLowerCase()) {
  console.error(
    `MCP_SERVER_NAME ("${serverName}") and FEISHU_MCP_SERVER_NAME ("${feishuServerName}") must be distinct.`,
  );
  process.exit(1);
}

const endpoint = `${apiUrl}/teams/${encodeURIComponent(teamId)}/mcp-servers`;

async function listTeamMcpServers() {
  const listRes = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!listRes.ok) {
    throw new Error(`Failed to list Nuphos team MCP servers: HTTP ${listRes.status}`);
  }
  const existing = await listRes.json();
  return Array.isArray(existing) ? existing : existing.mcpServers ?? existing.servers ?? [];
}

async function ensureServerRegistered(list, spec) {
  const found = list.find(
    (s) => typeof s?.name === "string" && s.name.toLowerCase() === spec.name.toLowerCase(),
  );
  if (found) {
    const existingUrl = String(found.url ?? "").replace(/\/+$/, "");
    const existingAuth = found.authType ?? "headers";
    if (existingUrl !== spec.url || existingAuth !== spec.authType) {
      console.error(
        `Existing Nuphos MCP server "${found.name}" (id=${found.id}) conflicts with desired target: stored url="${existingUrl}", authType="${existingAuth}" vs desired url="${spec.url}", authType="${spec.authType}". Update or remove it first.`,
      );
      process.exit(2);
    }
    console.log(
      `Nuphos team MCP server "${found.name}" already registered (id=${found.id}, url=${found.url}, authType=${existingAuth}).`,
    );
    return { status: "existing", id: found.id, name: found.name };
  }

  const createRes = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(spec.body),
    signal: AbortSignal.timeout(10_000),
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(
      `Failed to register MCP server "${spec.name}": HTTP ${createRes.status} ${errText}`,
    );
  }

  const created = await createRes.json();
  console.log(
    `Registered ${spec.label} "${spec.name}" on Nuphos team ${teamId}:`,
    JSON.stringify(created),
  );
  return { status: "created", created };
}

const existingList = await listTeamMcpServers();

if (paperclipMcpUrl) {
  if (!new URL(paperclipMcpUrl).pathname.endsWith("/mcp/paperclip")) {
    console.warn(
      `Warning: Paperclip-zh native personal MCP endpoint is /mcp/paperclip (got "${paperclipMcpUrl}"). OAuth 2.1 resource discovery requires matching /mcp/paperclip.`,
    );
  }
  await ensureServerRegistered(existingList, {
    name: serverName,
    url: paperclipMcpUrl,
    authType: "oauth",
    label: "Paperclip MCP server",
    body: {
      name: serverName,
      url: paperclipMcpUrl,
      authType: "oauth",
      oauth: { scopes },
    },
  });
}

if (feishuMcpUrl) {
  const parsedFeishu = new URL(feishuMcpUrl);
  const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(parsedFeishu.hostname);
  if (feishuAuthType === "headers" && !feishuBearerToken && !isLoopback) {
    console.warn(
      `Security warning: FEISHU_MCP_URL="${feishuMcpUrl}" uses authType="headers" with no FEISHU_MCP_BEARER_TOKEN. Place @larksuiteoapi/lark-mcp behind an authenticating HTTPS reverse proxy or OAuth gateway before exposing it beyond loopback.`,
    );
  }
  const body =
    feishuAuthType === "oauth"
      ? {
          name: feishuServerName,
          url: feishuMcpUrl,
          authType: "oauth",
          ...(feishuScopes.length > 0 ? { oauth: { scopes: feishuScopes } } : {}),
        }
      : {
          name: feishuServerName,
          url: feishuMcpUrl,
          authType: "headers",
          headers: feishuBearerToken
            ? [{ name: "Authorization", value: `Bearer ${feishuBearerToken}` }]
            : [],
        };

  await ensureServerRegistered(existingList, {
    name: feishuServerName,
    url: feishuMcpUrl,
    authType: feishuAuthType,
    label: "Official Feishu MCP server",
    body,
  });
}

if (paperclipMcpUrl) {
  console.log(
    "Next step: each Nuphos member signs in once via Nuphos UI (Settings -> MCP Servers -> Sign in) to authorize their own Paperclip OAuth 2.1 session.",
  );
}
