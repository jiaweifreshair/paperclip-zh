/**
 * Native HTTPS Feishu OpenAPI client (zero OS CLI subprocesses, zero shared ~/.lark-cli).
 *
 * Security invariants:
 * - Strict hostname allowlist (`open.feishu.cn`, `open.larksuite.com`) prevents SSRF and
 *   plaintext `app_id` / `app_secret` exfiltration via untrusted tool inputs.
 * - Rejects silent Bitable truncation past `MAX_BITABLE_PAGES` (3,000 rows).
 */

export type FeishuSourceType = "docx" | "wiki" | "bitable" | "minutes";
export type FeishuRegion = "cn" | "intl";

export type FeishuSourceConfig = {
  sourceType: FeishuSourceType;
  token: string;
  tableId?: string;
  recordId?: string;
  viewId?: string;
  region?: FeishuRegion;
  appIdSecretRef?: unknown;
  appSecretRef?: unknown;
};

export type FeishuFetchResult = {
  title: string;
  body: string;
};

export type FeishuErrorKind = "transient" | "rate_limited" | "denied" | "invalid";

export class FeishuApiError extends Error {
  constructor(
    readonly kind: FeishuErrorKind,
    message: string,
    readonly status?: number,
    readonly feishuCode?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const FEISHU_DENIED_CODES = new Set([403, 404, 91403, 1061004, 1061007, 131006, 1770032]);
const FEISHU_RATE_LIMIT_CODES = new Set([429, 99991400, 99991403]);
const MAX_BODY_CHARS = 250_000;
const MAX_BITABLE_PAGES = 30;
const ALLOWED_FEISHU_HOSTS = new Set(["open.feishu.cn", "open.larksuite.com"]);
const REGION_BASE_URLS: Record<FeishuRegion, string> = {
  cn: "https://open.feishu.cn/open-apis",
  intl: "https://open.larksuite.com/open-apis",
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function resolveFeishuBaseUrl(region?: FeishuRegion, overrideBaseUrl?: string): string {
  const value = (overrideBaseUrl?.trim() || REGION_BASE_URLS[region ?? "cn"]).replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new FeishuApiError("invalid", "Invalid Feishu API base URL");
  }
  if (parsed.protocol !== "https:" || !ALLOWED_FEISHU_HOSTS.has(parsed.hostname)) {
    throw new FeishuApiError(
      "invalid",
      `Feishu API host "${parsed.hostname}" is not allowlisted (allowed: open.feishu.cn, open.larksuite.com)`,
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new FeishuApiError("invalid", "Feishu API base URL must not include credentials or query");
  }
  return value;
}

function classifyFailure(status: number, code?: number, retryAfterHeader?: string | null): FeishuErrorKind {
  if (status === 429 || (code !== undefined && FEISHU_RATE_LIMIT_CODES.has(code))) {
    return "rate_limited";
  }
  if (status === 401 || status === 403 || status === 404 || (code !== undefined && FEISHU_DENIED_CODES.has(code))) {
    return "denied";
  }
  if (status >= 500 || status === 408 || retryAfterHeader) {
    return "transient";
  }
  return "transient";
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 300_000);
  return undefined;
}

async function feishuJson<T>(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, init);
  } catch (err) {
    throw new FeishuApiError(
      "transient",
      `Feishu network request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
  let payload: { code?: number; msg?: string; data?: T; tenant_access_token?: string };
  try {
    payload = (await res.json()) as { code?: number; msg?: string; data?: T; tenant_access_token?: string };
  } catch {
    throw new FeishuApiError(
      classifyFailure(res.status, undefined, res.headers.get("retry-after")),
      `Feishu returned non-JSON response (HTTP ${res.status})`,
      res.status,
      undefined,
      retryAfterMs,
    );
  }

  if (!res.ok || (typeof payload.code === "number" && payload.code !== 0)) {
    const kind = classifyFailure(res.status, payload.code, res.headers.get("retry-after"));
    throw new FeishuApiError(
      kind,
      `Feishu API error (HTTP ${res.status}, code=${payload.code ?? "n/a"}): ${payload.msg ?? "unknown"}`,
      res.status,
      payload.code,
      retryAfterMs,
    );
  }

  return (payload.data ?? payload) as T;
}

export async function fetchTenantAccessToken(
  fetchFn: FetchLike,
  appId: string,
  appSecret: string,
  region?: FeishuRegion,
): Promise<string> {
  const base = resolveFeishuBaseUrl(region);
  const data = await feishuJson<{ tenant_access_token?: string }>(
    fetchFn,
    `${base}/auth/v3/tenant_access_token/internal`,
    {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    },
  );
  if (!data.tenant_access_token) {
    throw new FeishuApiError("denied", "Feishu did not return tenant_access_token");
  }
  return data.tenant_access_token;
}

function formatBitableRecord(record: { record_id?: string; fields?: Record<string, unknown> }): string {
  const lines: string[] = [];
  if (record.record_id) lines.push(`记录编号：${record.record_id}`);
  for (const [k, raw] of Object.entries(record.fields ?? {})) {
    if (raw === null || raw === undefined) continue;
    const text =
      typeof raw === "string"
        ? raw.trim()
        : typeof raw === "number" || typeof raw === "boolean"
          ? String(raw)
          : Array.isArray(raw)
            ? raw
                .map((item) =>
                  typeof item === "object" && item && "text" in item
                    ? String((item as { text: unknown }).text)
                    : String(item),
                )
                .join(", ")
            : JSON.stringify(raw);
    if (text) lines.push(`- ${k}：${text}`);
  }
  return lines.join("\n");
}

export async function fetchFeishuSourceContent(
  fetchFn: FetchLike,
  accessToken: string,
  cfg: FeishuSourceConfig,
): Promise<FeishuFetchResult> {
  const base = resolveFeishuBaseUrl(cfg.region);
  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  let sourceType = cfg.sourceType;
  let objToken = cfg.token;
  let title = "";

  if (sourceType === "wiki") {
    const nodeData = await feishuJson<{
      node?: { obj_token?: string; obj_type?: string; title?: string };
    }>(fetchFn, `${base}/wiki/v2/spaces/get_node?token=${encodeURIComponent(cfg.token)}`, {
      method: "GET",
      headers: authHeaders,
    });
    const node = nodeData.node;
    if (!node?.obj_token || !node.obj_type) {
      throw new FeishuApiError("denied", "Wiki node not accessible or missing target object");
    }
    title = node.title ?? "";
    objToken = node.obj_token;
    if (node.obj_type === "docx") sourceType = "docx";
    else if (node.obj_type === "bitable") sourceType = "bitable";
    else throw new FeishuApiError("invalid", `Unsupported wiki target obj_type: ${node.obj_type}`);
  }

  if (sourceType === "docx") {
    const raw = await feishuJson<{ content?: string }>(
      fetchFn,
      `${base}/docx/v1/documents/${encodeURIComponent(objToken)}/raw_content`,
      { method: "GET", headers: authHeaders },
    );
    const body = String(raw.content ?? "");
    if (body.length > MAX_BODY_CHARS) {
      throw new FeishuApiError("invalid", `Document exceeds ${MAX_BODY_CHARS} character limit; split before syncing.`);
    }
    return { title: title || objToken, body };
  }

  if (sourceType === "bitable") {
    if (!cfg.tableId) {
      throw new FeishuApiError("invalid", "Bitable source requires tableId");
    }
    if (cfg.recordId) {
      const rec = await feishuJson<{
        record?: { record_id?: string; fields?: Record<string, unknown> };
      }>(
        fetchFn,
        `${base}/bitable/v1/apps/${encodeURIComponent(objToken)}/tables/${encodeURIComponent(cfg.tableId)}/records/${encodeURIComponent(cfg.recordId)}`,
        { method: "GET", headers: authHeaders },
      );
      if (!rec.record) {
        throw new FeishuApiError("denied", "Bitable record not found or inaccessible");
      }
      return {
        title: title || `${cfg.tableId}/${cfg.recordId}`,
        body: formatBitableRecord(rec.record),
      };
    }

    const chunks: string[] = [];
    let pageToken: string | undefined;
    let truncated = false;
    for (let page = 0; page < MAX_BITABLE_PAGES; page += 1) {
      const qs = new URLSearchParams({ page_size: "100" });
      if (cfg.viewId) qs.set("view_id", cfg.viewId);
      if (pageToken) qs.set("page_token", pageToken);
      const list = await feishuJson<{
        items?: Array<{ record_id?: string; fields?: Record<string, unknown> }>;
        has_more?: boolean;
        page_token?: string;
      }>(
        fetchFn,
        `${base}/bitable/v1/apps/${encodeURIComponent(objToken)}/tables/${encodeURIComponent(cfg.tableId)}/records?${qs}`,
        { method: "GET", headers: authHeaders },
      );
      for (const item of list.items ?? []) {
        chunks.push(formatBitableRecord(item));
      }
      if (!list.has_more || !list.page_token) {
        truncated = false;
        break;
      }
      pageToken = list.page_token;
      truncated = true;
    }
    if (truncated) {
      throw new FeishuApiError(
        "invalid",
        `Bitable exceeds ${MAX_BITABLE_PAGES * 100}-row sync cap; filter via viewId or recordId instead of truncating.`,
      );
    }
    const body = chunks.join("\n\n");
    if (body.length > MAX_BODY_CHARS) {
      throw new FeishuApiError("invalid", `Bitable content exceeds ${MAX_BODY_CHARS} character limit.`);
    }
    return { title: title || cfg.tableId, body };
  }

  if (sourceType === "minutes") {
    const data = await feishuJson<{ transcript?: string; content?: string }>(
      fetchFn,
      `${base}/minutes/v1/minutes/${encodeURIComponent(objToken)}/transcript`,
      { method: "GET", headers: authHeaders },
    );
    const body = String(data.transcript ?? data.content ?? "");
    if (body.length > MAX_BODY_CHARS) {
      throw new FeishuApiError("invalid", `Minutes transcript exceeds ${MAX_BODY_CHARS} character limit.`);
    }
    return { title: title || objToken, body };
  }

  throw new FeishuApiError("invalid", `Unsupported Feishu sourceType: ${String(sourceType)}`);
}
