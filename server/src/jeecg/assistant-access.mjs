import { check } from "../services/collaboration/errors.mjs";

const member = (id) =>
  typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
function ids(value) {
  const list = JSON.parse(value ?? "[]");
  check(Array.isArray(list) && list.every(member), "请配置组织成员编号列表。");
  return new Set(list);
}

// A legacy pilot must never turn into organization-wide access or dispatch
// just because the service was updated. Directory membership is verified by
// currentSession on EACH request, including paired and reduced-role sessions.
export function assistantAccess(env) {
  const legacy = env.ZM_ASSISTANT_ACCESS === undefined;
  const mode = legacy
    ? env.ZM_ASSISTANT_MEMBER
      ? "pilot"
      : "off"
    : env.ZM_ASSISTANT_ACCESS;
  check(
    legacy || ["off", "allowlist", "members"].includes(mode),
    "助理开放范围无效。",
  );
  if (mode === "off") return { mode };
  const members =
    mode === "pilot"
      ? ids(JSON.stringify([env.ZM_ASSISTANT_MEMBER]))
      : mode === "allowlist"
        ? ids(env.ZM_ASSISTANT_MEMBERS)
        : null;
  check(!members || members.size > 0, "请指定开通助理的组织成员。");
  const operators = legacy ? members : ids(env.ZM_ASSISTANT_DISPATCH_MEMBERS);
  const allowed = (id) => member(id) && (!members || members.has(id));
  return {
    mode,
    allowed,
    dispatch: (id) =>
      env.ZM_ASSISTANT_DISPATCH === "1" && allowed(id) && operators.has(id),
  };
}
