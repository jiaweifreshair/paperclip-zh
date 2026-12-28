import type { FeishuLocation, PluginFeishuSourceMeta, PluginOrgGovernance } from "./zhimai-plugin-org";

const sourceTypes: Record<string, FeishuLocation["sourceType"]> = {
  docx: "docx", wiki: "wiki", base: "bitable", minutes: "minutes",
};

export const sourceLabels: Record<string, string> = {
  manual: "组织资料", docx: "飞书文档", wiki: "飞书知识库", bitable: "多维表格", minutes: "会议纪要",
};

// Only send the resource identifiers used by the plugin, never the full share URL.
export function parseFeishuLink(input: string): FeishuLocation | string {
  const invalid = "请粘贴飞书或 Lark 的文档、知识库页面、多维表格或会议纪要链接。";
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return invalid;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname)) return invalid;
  const parts = /^\/(docx|wiki|base|minutes)\/([A-Za-z0-9_-]{1,160})\/?$/.exec(url.pathname);
  if (!parts) return invalid;
  const location: FeishuLocation = {
    region: url.hostname.endsWith("larksuite.com") ? "intl" : "cn",
    sourceType: sourceTypes[parts[1]],
    token: parts[2],
  };
  if (location.sourceType === "bitable" || location.sourceType === "wiki") {
    const tableId = url.searchParams.get("table");
    const viewId = url.searchParams.get("view");
    const recordId = url.searchParams.get("record");
    if (!tableId && (location.sourceType === "bitable" || viewId || recordId)) {
      return "请打开具体的数据表，再复制包含 table 参数的链接。";
    }
    if ([tableId, viewId, recordId].some(id => id !== null && !/^[A-Za-z0-9_-]{1,160}$/.test(id))) return invalid;
    if (tableId) location.tableId = tableId;
    if (recordId) location.recordId = recordId;
    else if (viewId) location.viewId = viewId;
  }
  return location;
}

export function visibleFlowSources(governance: PluginOrgGovernance | undefined, userId: string | null, isAdmin: boolean) {
  if (!governance || !userId) return [];
  if (isAdmin) return governance.feishuSources;
  const roles = new Set(governance.memberRoles
    .filter(role => role.userId === userId && role.status === "active")
    .map(role => role.roleKey));
  if (!roles.size) return [];
  return governance.feishuSources.filter(source => !source.grants.length || source.grants.some(key => roles.has(key)));
}

export function unavailableSource(source: PluginFeishuSourceMeta, now = Date.now()) {
  if (source.reviewRequired) return "变更待复核";
  if (!Number.isFinite(source.leaseUntilMs) || source.leaseUntilMs <= 0) return "未同步或已撤权";
  if (source.leaseUntilMs <= now) return "已过期";
  return "";
}
