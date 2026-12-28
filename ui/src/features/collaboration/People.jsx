import { uiText } from "@/i18n/workbench";
import { useState } from "react";
import { Network, Plus, Settings2, Search } from "lucide-react";
import { IP, roleNames, modes } from "./Resources";

function duties(r, id) {
  return Object.keys(roleNames)
    .filter((k) => r.policy?.[k]?.includes(id))
    .map((k) => uiText(roleNames[k]));
}
export function People({ s, onEdit }) {
  const [filter, search] = useState("");
  const [id, pick] = useState(s.me.id);
  const [target, setTarget] = useState("");
  const dept = (p) =>
    s.departments
      .filter((d) => p.departments.includes(d.id))
      .map((d) => d.name)
      .join(" / ") || uiText("未分配部门");
  const people = s.people.filter((p) =>
    (p.name + " " + dept(p))
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  const current = people.find((p) => p.id === id) || people[0];
  const linked = current
    ? s.resources.filter((r) => duties(r, current.id).length)
    : [];
  const choices = current
    ? s.resources.filter((r) => r.active && !linked.includes(r))
    : [];
  const selected = choices.find((r) => r.scene === target);
  return (
    <section className="split people" aria-label="人员与 Agent 的协同关系">
      <div className="panel list">
        <div className="search">
          <Search />
          <input
            type="search"
            placeholder="按姓名或部门查找"
            aria-label="查找组织成员"
            value={filter}
            onChange={(e) => {
              search(e.target.value);
              setTarget("");
            }}
          />
        </div>
        {people.map((p) => (
          <button
            key={p.id}
            aria-pressed={current?.id === p.id}
            className={current?.id === p.id ? "selected" : ""}
            onClick={() => {
              pick(p.id);
              setTarget("");
            }}
          >
            <span className="row">
              <span className="avatar">{p.name.slice(0, 1)}</span>
              <span>
                <b>{p.name}</b>
                <small>{dept(p)}</small>
              </span>
            </span>
          </button>
        ))}
        {!people.length && <small className="empty">未找到成员</small>}
      </div>
      {current && (
        <div className="panel relations">
          <div className="row spread wrap">
            <h2>{current.name} 的协同分工</h2>
            <small>
              {linked.filter((r) => !r.version).length} 个神经元 ·{" "}
              {linked.filter((r) => r.version).length} 个神经节
            </small>
          </div>
          <div className="row add">
            <select
              aria-label="选择要关联的神经元或神经节"
              value={selected?.scene || ""}
              onChange={(e) => setTarget(e.target.value)}
              disabled={!choices.length}
            >
              <option value="">
                {choices.length ? "选择神经元或神经节" : "所有可用岗位均已关联"}
              </option>
              {[false, true].map((group) => (
                <optgroup
                  key={String(group)}
                  label={group ? "神经节" : "神经元"}
                >
                  {choices
                    .filter((r) => !!r.version === group)
                    .map((r) => (
                      <option key={r.scene} value={r.scene}>
                        {r.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <button
              className="dark"
              disabled={!selected}
              onClick={() => onEdit(selected, current.id)}
            >
              <Plus />
              添加关联
            </button>
          </div>
          {linked.map((r) => (
            <div className="row spread relation" key={r.scene}>
              <div className="row">
                {r.version ? (
                  <b className="square">
                    <Network />
                  </b>
                ) : (
                  <IP id={r.leadRole} />
                )}
                <div>
                  <strong>{r.name}</strong>
                  <small>
                    {r.version ? "神经节" : "神经元"} ·{" "}
                    {r.active ? uiText(modes[r.mode]) : "已暂停"}
                  </small>
                </div>
              </div>
              <div className="row wrap">
                {duties(r, current.id).map((d) => (
                  <span className="badge" key={d}>
                    {d}
                  </span>
                ))}
              </div>
              <button onClick={() => onEdit(r)}>
                <Settings2 />
                配置协同
              </button>
            </div>
          ))}
          {!linked.length && (
            <div className="empty">
              暂未分配职责，请先选择要协同的神经元或神经节。
            </div>
          )}
        </div>
      )}
    </section>
  );
}
