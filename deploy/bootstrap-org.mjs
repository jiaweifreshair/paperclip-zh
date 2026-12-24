#!/usr/bin/env node
/**
 * Idempotent production bootstrapper for Paperclip-zh + @paperclipai/plugin-llm-wiki
 * + @zhimai/plugin-org.
 *
 * What it automates:
 *   1. Verifies `/api/health` (`status === "ok"`, `deploymentMode === "authenticated"` unless `--allow-local`).
 *   2. Installs & enables `paperclipai.plugin-llm-wiki` and `zhimai.plugin-org` (idempotent).
 *   3. Bootstraps the initial company governance administrator (`admin-bootstrap`).
 *   4. Connects and finishes each plugin's implicit connector with `access: "all_agents"`
 *      so company agents can immediately invoke `zhimai_*` and `wiki_*` tools.
 *   5. Optionally enables `plugin-llm-wiki` active-project distillation (`--enable-wiki-distillation`).
 *
 * Usage:
 *   PAPERCLIP_URL=https://org.example.com \
 *   PAPERCLIP_COMPANY_ID=<company-uuid> \
 *   PAPERCLIP_TOKEN=<pcp_board_...> \
 *   node deploy/bootstrap-org.mjs \
 *     --wiki-path /app/packages/plugins/plugin-llm-wiki \
 *     --org-path /app/packages/plugins/plugin-zhimai-org \
 *     --enable-wiki-distillation
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_WIKI_KEY = "paperclipai.plugin-llm-wiki";
const DEFAULT_ORG_KEY = "zhimai.plugin-org";
const LEGACY_METHOD_KEY = "default";

function parseArgs(argv) {
  const opts = {
    url: (process.env.PAPERCLIP_URL ?? "").replace(/\/+$/, ""),
    companyId: (process.env.PAPERCLIP_COMPANY_ID ?? "").trim(),
    token: (process.env.PAPERCLIP_TOKEN ?? "").trim(),
    wikiPath: process.env.ZHIMAI_WIKI_PLUGIN_PATH ?? "",
    wikiRoot: process.env.ZHIMAI_WIKI_ROOT_PATH ?? "",
    orgPath: process.env.ZHIMAI_ORG_PLUGIN_PATH ?? "",
    allowLocal: false,
    skipInstall: false,
    skipConnectors: false,
    enableWikiDistillation: false,
    waitTimeoutMs: 60_000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url") opts.url = String(argv[++i] ?? "").replace(/\/+$/, "");
    else if (arg === "--company-id") opts.companyId = String(argv[++i] ?? "").trim();
    else if (arg === "--token") opts.token = String(argv[++i] ?? "").trim();
    else if (arg === "--wiki-path") opts.wikiPath = String(argv[++i] ?? "").trim();
    else if (arg === "--wiki-root") opts.wikiRoot = String(argv[++i] ?? "").trim();
    else if (arg === "--org-path") opts.orgPath = String(argv[++i] ?? "").trim();
    else if (arg === "--allow-local") opts.allowLocal = true;
    else if (arg === "--skip-install") opts.skipInstall = true;
    else if (arg === "--skip-connectors") opts.skipConnectors = true;
    else if (arg === "--enable-wiki-distillation") opts.enableWikiDistillation = true;
    else if (arg === "--wait-timeout-ms") opts.waitTimeoutMs = Number(argv[++i] ?? 60_000);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node bootstrap-org.mjs --url <origin> --company-id <uuid> --token <bearer> [--wiki-path <path>] [--org-path <path>] [--skip-install] [--skip-connectors] [--enable-wiki-distillation] [--allow-local]",
      );
      process.exit(0);
    }
  }
  return opts;
}

export async function apiRequest(baseUrl, token, route, { method = "GET", body } = {}, fetchFn = fetch) {
  const headers = {
    Accept: "application/json",
    Origin: new URL(baseUrl).origin,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  const res = await fetchFn(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 300) };
    }
  }
  if (!res.ok) {
    const err = new Error(
      `HTTP ${res.status} on ${method} ${route}: ${json?.message ?? json?.error ?? text.slice(0, 200)}`,
    );
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

export async function ensurePluginReady(
  { baseUrl, token, pluginKey, localPath, skipInstall, waitTimeoutMs = 30_000 },
  fetchFn = fetch,
) {
  const listPlugins = async () => {
    const data = await apiRequest(baseUrl, token, "/api/plugins", {}, fetchFn);
    return Array.isArray(data) ? data : data?.plugins ?? [];
  };

  let plugins = await listPlugins();
  let found = plugins.find((p) => p.pluginKey === pluginKey || p.id === pluginKey);

  if (!found && !skipInstall) {
    if (!localPath) {
      throw new Error(
        `Plugin "${pluginKey}" is not installed and no local path was provided (--wiki-path / --org-path).`,
      );
    }
    found = await apiRequest(
      baseUrl,
      token,
      "/api/plugins/install",
      {
        method: "POST",
        body: { packageName: localPath, isLocalPath: true },
      },
      fetchFn,
    );
  }
  if (!found) {
    return { pluginKey, status: "missing", installed: false, enabled: false };
  }

  let enabledAction = false;
  if (found.status !== "ready") {
    await apiRequest(
      baseUrl,
      token,
      `/api/plugins/${encodeURIComponent(found.id ?? pluginKey)}/enable`,
      { method: "POST", body: {} },
      fetchFn,
    );
    enabledAction = true;
  }

  const deadline = Date.now() + Math.max(1000, waitTimeoutMs);
  while (Date.now() < deadline) {
    plugins = await listPlugins();
    const current = plugins.find((p) => p.pluginKey === pluginKey || p.id === found.id);
    if (current?.status === "ready") {
      return {
        pluginKey,
        id: current.id,
        status: current.status,
        installed: true,
        enabled: true,
        enabledAction,
      };
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  return {
    pluginKey,
    id: found.id,
    status: found.status ?? "unknown",
    installed: true,
    enabled: false,
    enabledAction,
  };
}

export function findPluginGallerySlug(galleryEntries, pluginKey) {
  const entries = Array.isArray(galleryEntries)
    ? galleryEntries
    : galleryEntries?.entries ?? galleryEntries?.apps ?? galleryEntries?.gallery ?? [];
  const exact = entries.find(
    (entry) =>
      entry?.plugin?.pluginKey === pluginKey ||
      entry?.slug === `plugin:${pluginKey}:${LEGACY_METHOD_KEY}` ||
      entry?.slug === `plugin:${pluginKey}`,
  );
  if (exact?.slug) return exact.slug;
  const partial = entries.find(
    (entry) => typeof entry?.slug === "string" && entry.slug.includes(pluginKey),
  );
  return partial?.slug ?? `plugin:${pluginKey}:${LEGACY_METHOD_KEY}`;
}

export async function ensureAllAgentsConnectorAccess(
  { baseUrl, token, companyId, pluginKey },
  fetchFn = fetch,
) {
  const gallery = await apiRequest(
    baseUrl,
    token,
    `/api/companies/${encodeURIComponent(companyId)}/tools/gallery`,
    {},
    fetchFn,
  );
  const galleryKey = findPluginGallerySlug(gallery, pluginKey);

  const connected = await apiRequest(
    baseUrl,
    token,
    `/api/companies/${encodeURIComponent(companyId)}/tools/apps/connect`,
    {
      method: "POST",
      body: {
        galleryKey,
        connectionMethodKey: LEGACY_METHOD_KEY,
        grantKind: "organization",
      },
    },
    fetchFn,
  );

  const connectionId = connected?.connectionId ?? connected?.connection?.id;
  if (!connectionId) {
    throw new Error(`connectGalleryApp did not return a connectionId for ${pluginKey}`);
  }
  const catalog = Array.isArray(connected?.catalog) ? connected.catalog : [];
  const enabledCatalogEntryIds = catalog
    .filter((entry) => !entry.status || entry.status === "active")
    .map((entry) => entry.id)
    .filter((id) => typeof id === "string" && id.length > 0);

  const finished = await apiRequest(
    baseUrl,
    token,
    `/api/companies/${encodeURIComponent(companyId)}/tools/apps/${encodeURIComponent(connectionId)}/finish`,
    {
      method: "POST",
      body: {
        enabledCatalogEntryIds,
        askFirstCatalogEntryIds: [],
        access: "all_agents",
      },
    },
    fetchFn,
  );

  return {
    pluginKey,
    galleryKey,
    connectionId,
    enabledToolCount: enabledCatalogEntryIds.length,
    profileId: finished?.profile?.id ?? null,
    access: "all_agents",
  };
}

export async function bootstrapOrganization(opts, fetchFn = fetch) {
  if (!opts.url || !opts.companyId) {
    throw new Error("PAPERCLIP_URL (--url) and PAPERCLIP_COMPANY_ID (--company-id) are required.");
  }

  const health = await apiRequest(opts.url, opts.token, "/api/health", {}, fetchFn);
  if (health?.status !== "ok") {
    throw new Error(`Paperclip health check failed: ${JSON.stringify(health)}`);
  }
  if (!opts.allowLocal && health.deploymentMode !== "authenticated") {
    throw new Error(
      `Expected deploymentMode="authenticated" for production bootstrap (got "${health.deploymentMode}"). Pass --allow-local to override.`,
    );
  }

  const plugins = [];
  for (const [pluginKey, localPath] of [
    [DEFAULT_WIKI_KEY, opts.wikiPath],
    [DEFAULT_ORG_KEY, opts.orgPath],
  ]) {
    const res = await ensurePluginReady(
      {
        baseUrl: opts.url,
        token: opts.token,
        pluginKey,
        localPath,
        skipInstall: opts.skipInstall,
        waitTimeoutMs: opts.waitTimeoutMs,
      },
      fetchFn,
    );
    plugins.push(res);
  }

  let adminBootstrap = null;
  const orgPlugin = plugins.find((p) => p.pluginKey === DEFAULT_ORG_KEY);
  if (orgPlugin?.status === "ready") {
    const res = await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${DEFAULT_ORG_KEY}/actions/admin-bootstrap`,
      { method: "POST", body: { companyId: opts.companyId, params: {} } },
      fetchFn,
    );
    adminBootstrap = res?.data ?? res;
  }

  const connectors = [];
  if (!opts.skipConnectors) {
    for (const plugin of plugins) {
      if (plugin.status !== "ready") continue;
      const grant = await ensureAllAgentsConnectorAccess(
        {
          baseUrl: opts.url,
          token: opts.token,
          companyId: opts.companyId,
          pluginKey: plugin.pluginKey,
        },
        fetchFn,
      );
      connectors.push(grant);
    }
  }

  let wikiRoot = null;
  const wikiPlugin = plugins.find((p) => p.pluginKey === DEFAULT_WIKI_KEY);
  if (opts.wikiRoot && wikiPlugin?.status === "ready") {
    wikiRoot = await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${DEFAULT_WIKI_KEY}/companies/${encodeURIComponent(opts.companyId)}/local-folders/wiki-root`,
      {
        method: "PUT",
        body: { path: opts.wikiRoot, access: "readWrite" },
      },
      fetchFn,
    );
  }

  let wikiDistillation = null;
  if (opts.enableWikiDistillation && wikiPlugin?.status === "ready") {
    const res = await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${DEFAULT_WIKI_KEY}/actions/enable-paperclip-distillation-active-projects`,
      { method: "POST", body: { companyId: opts.companyId, params: {} } },
      fetchFn,
    );
    wikiDistillation = res?.data ?? res;
  }

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    health: { status: health.status, deploymentMode: health.deploymentMode },
    companyId: opts.companyId,
    plugins,
    adminBootstrap,
    connectors,
    wikiRoot,
    wikiDistillation,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  bootstrapOrganization(opts)
    .then((receipt) => {
      console.log(JSON.stringify(receipt, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
