import { createHash } from "node:crypto";

const uuid = (id) =>
  typeof id === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const maxSources = 8;
const maxExcerpt = 400;
const words = new Intl.Segmenter("zh", { granularity: "word" });
const filler = new Set(
  "请问 帮我 这个 现在 我的 我们 根据 参考 关于 文档 资料 信息 项目 任务 问题 需要 完成 处理 进行 一下 the and for with".split(
    " ",
  ),
);

function keywords(query) {
  const values = new Set();
  const lower = query.trim().toLowerCase();
  // Include exact phrases even if the segmenter splits an unfamiliar product name.
  if (lower.length >= 2 && /\p{L}/u.test(lower) && !filler.has(lower))
    values.add(lower);
  for (const { segment, isWordLike } of words.segment(lower)) {
    if (isWordLike && segment.length >= 2 && !filler.has(segment))
      values.add(segment);
    if (values.size === 32) break;
  }
  return values;
}

// Return only the strongest matching sentence. Neither the title nor the
// presence of a single approved source justifies exposing unrelated content.
function excerpt(body, terms) {
  let best = "";
  let bestScore = 0;
  for (const [sentence] of body.matchAll(/[^\r\n。！？]+[。！？]?/gu)) {
    const lower = sentence.toLowerCase();
    let score = 0;
    let pivot = -1;
    for (const term of terms) {
      const pos = lower.indexOf(term);
      if (pos < 0) continue;
      if (pivot < 0) pivot = pos;
      score += term.length;
    }
    if (score <= bestScore) continue;
    bestScore = score;
    const start = Math.max(
      0,
      Math.min(pivot - 100, sentence.length - maxExcerpt),
    );
    best = sentence
      .slice(start, start + maxExcerpt)
      .trim()
      .toWellFormed();
  }
  return best;
}

// The authenticated host supplies call, project membership and grants. Grants
// narrow the actor's live source permissions, never replace them. No caching.
export async function readDocuments({
  call,
  companyId,
  projectId,
  grants,
  sourceIds,
  query,
}) {
  if (
    !uuid(companyId) ||
    !uuid(projectId) ||
    !Array.isArray(grants) ||
    typeof query !== "string" ||
    !query.trim() ||
    query.length > 4000
  ) {
    throw new Error("请检查项目、资料授权和检索内容。");
  }
  const allowed = new Set();
  for (const grant of grants) {
    if (grant?.companyId === companyId && grant.projectId === projectId)
      allowed.add(grant.sourceId);
  }
  const selected = sourceIds === undefined ? [...allowed] : sourceIds;
  if (
    !Array.isArray(selected) ||
    selected.length > maxSources ||
    ![...selected].every((id) => uuid(id) && allowed.has(id))
  ) {
    throw new Error("请从当前项目授权的资料中选择，最多 8 份。");
  }

  const terms = keywords(query);
  if (!terms.size) return [];
  const documents = [];
  let expires = Infinity;
  try {
    for (const sourceId of new Set(selected)) {
      const { data } = await call(
        "plugins/zhimai.plugin-org/actions/source-read",
        {
          companyId,
          params: { sourceId },
        },
      );
      const { id, title, rev, contentHash, leaseUntilMs, body } = data;
      if (
        id !== sourceId ||
        (data.companyId !== undefined && data.companyId !== companyId) ||
        data.reviewRequired ||
        !Number.isSafeInteger(leaseUntilMs) ||
        leaseUntilMs <= Date.now() ||
        !Number.isSafeInteger(rev) ||
        rev < 1 ||
        typeof title !== "string" ||
        title.length > 256 ||
        /[\r\n\0]/.test(title) ||
        typeof body !== "string" ||
        Buffer.byteLength(body) > 256 * 1024 ||
        body.includes("\0") ||
        createHash("sha256").update(body).digest("hex") !== contentHash
      ) {
        throw new Error();
      }
      expires = Math.min(expires, leaseUntilMs);
      const text = excerpt(body, terms);
      if (text) documents.push({ id, title, rev, contentHash, text });
    }
    if (expires <= Date.now()) throw new Error();
  } catch {
    // Neither the upstream message nor a partial set of excerpts may escape.
    throw new Error("无法核实资料内容或访问权限，请刷新资料并重试。");
  }
  return documents;
}
