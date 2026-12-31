import { useMemo, useRef, useState } from "react";
import { Check, CornerDownRight, Search, UsersRound, X } from "lucide-react";
import { uiText } from "@/i18n/workbench";
import { roleNames } from "./Resources.jsx";

export type Duty = keyof typeof roleNames;
type Department = { id: string; name: string; parent?: string | null };
type Member = { id: string; name: string; departments?: string[] };
export type MemberDirectory = {
  organization?: string;
  departments?: Department[];
  people: Member[];
};

const normalize = (text: string) => text.normalize("NFKC").trim().toLowerCase();
const pageSize = 40;

// Keep directory order, including children returned before their parents. Missing
// parents and cycles must never hide people or recurse indefinitely.
function indexDirectory(people: Member[], departments: Department[] = []) {
  const byId = new Map(departments.map((d) => [d.id, d]));
  const children = new Map<string, Department[]>();
  for (const d of departments) {
    const parent = d.parent && byId.has(d.parent) ? d.parent : "";
    const items = children.get(parent) ?? [];
    items.push(d);
    children.set(parent, items);
  }

  type Branch = {
    id: string;
    name: string;
    path: string;
    depth: number;
    count: number;
  };
  const groups = new Map<string, Branch>();
  const roots = children.get("") ?? [];
  for (const root of [...roots, ...departments]) {
    if (groups.has(root.id)) continue;
    const stack = [{ node: root, path: "", depth: 0 }];
    while (stack.length) {
      const { node, path, depth } = stack.pop()!;
      if (groups.has(node.id)) continue;
      const fullName = path ? path + " / " + node.name : node.name;
      groups.set(node.id, {
        id: "dept-" + node.id,
        name: node.name,
        path: fullName,
        depth,
        count: 0,
      });
      const sub = children.get(node.id) ?? [];
      for (let i = sub.length - 1; i >= 0; i--) {
        stack.push({ node: sub[i], path: fullName, depth: depth + 1 });
      }
    }
  }

  const unassigned = uiText("未分配部门");
  let unassignedCount = 0;
  const members = people.map((person) => {
    const membership = new Set<string>();
    const paths = new Set<string>();
    for (const id of person.departments ?? []) {
      const department = groups.get(id);
      if (!department) continue;
      paths.add(department.path);
      let item = byId.get(id);
      while (item) {
        const group = groups.get(item.id)!;
        if (membership.has(group.id)) break;
        membership.add(group.id);
        group.count++;
        item = item.parent ? byId.get(item.parent) : undefined;
      }
    }
    if (!membership.size) {
      membership.add("unassigned");
      unassignedCount++;
    }
    const path = paths.size ? [...paths].join(" · ") : unassigned;
    return {
      person,
      membership,
      path,
      search: normalize(person.name + " " + path),
    };
  });
  const options = [...groups.values()];
  if (options.length && unassignedCount) {
    options.push({
      id: "unassigned",
      name: unassigned,
      path: unassigned,
      depth: 0,
      count: unassignedCount,
    });
  }
  if (options.length) {
    const name = uiText("全部成员");
    options.unshift({
      id: "",
      name,
      path: name,
      depth: 0,
      count: members.length,
    });
  }
  return { members, options };
}

export function DutyPicker({
  directory: { organization, people, departments },
  duties,
  policy,
  onToggle,
  busy,
}: {
  directory: MemberDirectory;
  duties: Duty[];
  policy: Record<Duty, string[]>;
  onToggle: (key: Duty, id: string) => void;
  busy: boolean;
}) {
  const { members, options } = useMemo(
    () => indexDirectory(people, departments),
    [people, departments],
  );
  const [department, select] = useState("");
  const [query, search] = useState("");
  const [onlySelected, restrict] = useState(false);
  const [limit, show] = useState(pageSize);
  const searchBox = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const selected = new Set(duties.flatMap((key) => policy[key]));
  const columns = duties.map((key) => ({
    key,
    label: uiText(roleNames[key]),
    ids: new Set(policy[key]),
  }));
  const current = options.some((d) => d.id === department) ? department : "";
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const visible = members.filter(
    ({ person, membership, search }) =>
      (!current || membership.has(current)) &&
      (!onlySelected || selected.has(person.id)) &&
      terms.every((term) => search.includes(term)),
  );
  function resetPage() {
    show(pageSize);
    if (rows.current) rows.current.scrollTop = 0;
  }
  function choose(id: string) {
    select(id);
    resetPage();
  }
  const label = uiText(options.length ? "按姓名或部门查找" : "搜索姓名");
  return (
    <section className="duty-picker" aria-label={uiText("按组织分配职责")}>
      <div className="duty-toolbar">
        <div className="duty-search">
          <Search aria-hidden="true" />
          <input
            ref={searchBox}
            type="search"
            aria-label={label}
            placeholder={label}
            autoComplete="off"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              resetPage();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={uiText("清空搜索")}
              onClick={() => {
                search("");
                resetPage();
                searchBox.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="button"
          aria-pressed={onlySelected}
          aria-label={uiText("只看已选")}
          onClick={() => {
            restrict(!onlySelected);
            resetPage();
          }}
        >
          {onlySelected && <Check aria-hidden="true" />}
          {uiText("只看已选")} ({selected.size})
        </button>
      </div>
      <div className="duty-layout">
        {options.length > 0 && (
          <>
            <div
              className="duty-departments"
              role="group"
              aria-label={uiText("组织架构")}
            >
              <strong>{organization || uiText("组织架构")}</strong>
              {options.map((d) => (
                <button
                  type="button"
                  key={d.id}
                  title={d.path}
                  aria-label={d.name}
                  aria-pressed={d.id === current}
                  onClick={() => choose(d.id)}
                  style={{
                    paddingInlineStart: `calc(var(--unit) * ${2 + Math.min(d.depth, 4) * 3})`,
                  }}
                >
                  {d.depth > 0 ? (
                    <CornerDownRight aria-hidden="true" />
                  ) : (
                    !d.id && <UsersRound aria-hidden="true" />
                  )}
                  <span>{d.name}</span>
                  <small>{d.count}</small>
                </button>
              ))}
            </div>
            <select
              className="duty-mobile"
              aria-label={uiText("按部门筛选")}
              value={current}
              onChange={(e) => choose(e.target.value)}
            >
              {options.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.path} ({d.count})
                </option>
              ))}
            </select>
          </>
        )}
        <div className="duty-members" ref={rows}>
          <table aria-label={uiText("按组织分配职责")}>
            <thead>
              <tr>
                <th scope="col" aria-live="polite">
                  {uiText("成员")} ({visible.length})
                </th>
                {columns.map((c) => (
                  <th key={c.key} scope="col">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, limit).map(({ person, path }) => (
                <tr key={person.id}>
                  <th scope="row">
                    {person.name}
                    {options.length > 0 && <small>{path}</small>}
                  </th>
                  {columns.map(({ key, label, ids }) => {
                    const checked = ids.has(person.id);
                    return (
                      <td key={key}>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={label + " " + person.name}
                          aria-pressed={checked}
                          title={person.name + " · " + label}
                          onClick={() => onToggle(key, person.id)}
                        >
                          <span>{checked && <Check aria-hidden="true" />}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && (
            <div className="duty-empty" role="status">
              {!members.length
                ? uiText("暂无可分配成员，请先关联人员目录。")
                : uiText("未找到成员")}
              {(current || onlySelected || query) && (
                <button
                  type="button"
                  onClick={() => {
                    choose("");
                    restrict(false);
                    search("");
                  }}
                >
                  {uiText("清除筛选")}
                </button>
              )}
            </div>
          )}
          {visible.length > limit && (
            <button
              className="duty-more"
              type="button"
              onClick={() => show(limit + pageSize)}
            >
              {uiText("显示更多成员")}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
