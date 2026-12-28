import { detectCredentialLeak, detectSensitiveLeak } from "../flows/engine.js";

// Only explicit, content-free errors may cross the source action boundary.
// Database exceptions can include the entire SQL argument list, including body.
export class SourceError extends Error {}

export async function protectSourceResult<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError("资料服务暂时不可用，请刷新资料列表核对后重试。");
  }
}

// Local text has no remote lease. Existing flow and entity checks require a
// positive, non-expired lease, so use the last millisecond of year 9999.
export const MANUAL_VALID_UNTIL_MS = 253402300799999;

export function parseManualSource(params: Record<string, unknown>) {
  const title = typeof params.title === "string" ? params.title.trim() : "";
  const body = typeof params.body === "string" ? params.body : "";
  if (!title || title.length > 120 || /[\r\n\0]/.test(title)) {
    throw new SourceError("请填写 1 至 120 个字的单行标题。");
  }
  if (!body.trim() || body.length > 50_000 || body.includes("\0")) {
    throw new SourceError("请填写 1 至 50000 个字的资料正文。");
  }
  // Titles appear in governance metadata. Authorized bodies are local business
  // inputs and may contain amounts required by the deterministic calculators.
  if (detectSensitiveLeak(title)) throw new SourceError("请移除标题中的敏感信息。");
  if (detectCredentialLeak(body)) throw new SourceError("请移除资料正文中的密钥或连接凭据。");
  if (params.syncToWiki !== undefined && params.syncToWiki !== false) {
    throw new SourceError("自建资料不能直接同步到全公司可读的 Wiki。");
  }
  if (!Array.isArray(params.grants)) throw new SourceError("请明确选择资料可见岗位。");
  const grants = [...new Set(params.grants.map((role) => {
    if (typeof role !== "string" || !/^[a-z0-9_-]{1,48}$/i.test(role.trim())) {
      throw new SourceError("资料可见岗位无效。");
    }
    return role.trim();
  }))].sort();
  if (params.sourceId === undefined && params.expectedRev === undefined) {
    return { title, body, grants };
  }
  const sourceId = typeof params.sourceId === "string" ? params.sourceId.trim() : "";
  if (!sourceId) throw new SourceError("请指定要更新的资料。");
  const expectedRev = params.expectedRev;
  if (typeof expectedRev !== "number" || !Number.isSafeInteger(expectedRev) || expectedRev < 1) {
    throw new SourceError("更新资料需要有效版本号 expectedRev。");
  }
  return { title, body, grants, sourceId, expectedRev };
}
