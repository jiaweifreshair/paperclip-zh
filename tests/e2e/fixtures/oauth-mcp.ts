import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { listenOnFetchAllowedPort } from "../fetch-allowed-port";

// A disposable issuer and resource server. No interception of Paperclip requests,
// no credentials from the developer's browser, and no third-party tenant writes.
export async function startOAuthMcp(baseURL: string) {
  const clients = new Map<string, string>();
  const consents = new Map<string, URLSearchParams>();
  const codes = new Map<string, URLSearchParams>();
  const issued: string[] = [];
  const counters = { reads: 0, denied: 0, exchanges: 0 };
  let bearer: string | null = null;
  let origin: string;
  const callback = new URL("/api/tools/oauth/callback", baseURL);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, origin);
    const resource = origin + "/mcp";
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    let body = "";
    for await (const chunk of req) body += chunk;
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json({ resource, authorization_servers: [origin], scopes_supported: ["rows.read"] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
        registration_endpoint: origin + "/register", scopes_supported: ["rows.read"],
        grant_types_supported: ["authorization_code"], response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (url.pathname === "/register" && req.method === "POST") {
      const registration = JSON.parse(body);
      const redirect = registration.redirect_uris?.[0];
      if (![callback.href, callback.href.replace("127.0.0.1", "localhost")].includes(redirect)) {
        return json({ error: "invalid_redirect_uri" }, 400);
      }
      const client = randomUUID();
      clients.set(client, redirect);
      return json({ ...registration, client_id: client, token_endpoint_auth_method: "none" }, 201);
    }
    if (url.pathname === "/authorize" && req.method === "GET") {
      const q = url.searchParams;
      if (q.get("redirect_uri") !== clients.get(q.get("client_id") ?? "") ||
          q.get("response_type") !== "code" || !q.get("state") || !q.get("code_challenge") ||
          q.get("code_challenge_method") !== "S256" || q.get("resource") !== resource ||
          (q.has("scope") && q.get("scope") !== "rows.read")) {
        return json({ error: "invalid_request" }, 400);
      }
      const consent = randomUUID();
      consents.set(consent, q);
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(`<form method="post" action="/consent"><button name="id" value="${consent}">Allow rows.read</button></form>`);
      return;
    }
    const form = new URLSearchParams(body);
    if (url.pathname === "/consent" && req.method === "POST") {
      const id = form.get("id") ?? "";
      const q = consents.get(id);
      if (!q || req.headers.origin !== origin) return json({ error: "access_denied" }, 403);
      consents.delete(id);
      const code = randomUUID();
      codes.set(code, q);
      const target = new URL(q.get("redirect_uri")!);
      target.search = new URLSearchParams({ state: q.get("state")!, code, iss: origin }).toString();
      res.writeHead(303, { location: target.href, "referrer-policy": "no-referrer" }).end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const code = form.get("code") ?? "";
      const q = codes.get(code);
      codes.delete(code);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!q || form.get("grant_type") !== "authorization_code" || form.get("resource") !== resource ||
          form.get("redirect_uri") !== q.get("redirect_uri") || form.get("client_id") !== q.get("client_id") ||
          challenge !== q.get("code_challenge")) return json({ error: "invalid_grant" }, 400);
      bearer = randomUUID();
      issued.push(bearer);
      counters.exchanges++;
      return json({ access_token: bearer, token_type: "Bearer", expires_in: 3600, scope: "rows.read" });
    }
    if (url.pathname !== "/mcp") return json({}, 404);
    if (!bearer || req.headers.authorization !== "Bearer " + bearer) {
      if (req.headers.authorization) counters.denied++;
      res.setHeader("www-authenticate", `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="rows.read"`);
      return json({ error: "invalid_token" }, 401);
    }
    const rpc = JSON.parse(body || "{}");
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id: rpc.id, result });
    if (rpc.method === "initialize") return reply({
      protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Rows", version: "1" },
    });
    if (rpc.method === "notifications/initialized") return res.writeHead(202).end();
    if (rpc.method === "tools/list") return reply({ tools: [{
      name: "list_rows", description: "Read rows", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: {} },
    }] });
    if (rpc.method === "tools/call" && rpc.params?.name === "list_rows") {
      counters.reads++;
      return reply({ content: [{ type: "text", text: "row-" + counters.exchanges }] });
    }
    return json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Unsupported method" } });
  });
  origin = "http://127.0.0.1:" + await listenOnFetchAllowedPort(server);
  return {
    url: origin + "/mcp", counters,
    revoke() { bearer = null; },
    containsToken(value: unknown) { return issued.some((token) => JSON.stringify(value).includes(token)); },
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
