import { uiText } from "@/i18n/workbench";
import {
  UsersRound,
  Network,
  Blend,
  ClipboardList,
  BookOpenCheck,
  Plus,
  Settings2,
} from "lucide-react";
export const adminNav = [
  ["people", "人员与神经元", UsersRound],
  ["units", "按神经元", Blend],
  ["groups", "按神经节", Network],
  ["tasks", "任务跟踪", ClipboardList],
  ["knowledge", "验收记录", BookOpenCheck],
];
export const roleNames = {
  owners: "负责人",
  reviewers: "复核人",
  deciders: "决策人",
  partners: "协作人",
};
export const modes = {
  decision: "人工决策",
  review: "人工复核",
  manual: "人工调度",
  auto: "自动交付",
};
// The native board only serves the built assets, not the directory server's /assets/ip route.
const portraits = import.meta.glob("../../components/zhimai-crew/ip/*.svg", {
  eager: true, import: "default", query: "?no-inline",
});
export function IP({ id }) {
  const art = portraits[`../../components/zhimai-crew/ip/${id}.svg`]
    ?? portraits["../../components/zhimai-crew/ip/ops.svg"];
  return <img className="ip" src={art} alt="" />;
}
export function Resources({ s, nav, onCreate, onEdit, onStart }) {
  const group = nav === "groups";
  const items = s.resources.filter((r) => !!r.version === group);
  return (
    <>
      <div className="row spread bar">
        <span>
          {group
            ? "神经节由多个神经元协作完成任务。"
            : "直接授权允许成员单独调度一个神经元。"}
        </span>
        {group && s.admin && !s.rehearsal && (
          <button className="dark" onClick={onCreate}>
            <Plus />
            新建神经节
          </button>
        )}
      </div>
      <div className="cards">
        {items.map((r) => (
          <div className="panel card" key={r.scene}>
            <div className="row spread">
              <div className="row">
                {group ? (
                  <b className="square">
                    <Network />
                  </b>
                ) : (
                  <IP id={r.leadRole} />
                )}
                <h2>{r.name}</h2>
              </div>
              <span className="badge">
                {r.active ? uiText(modes[r.mode] || "待授权") : "已暂停"}
              </span>
            </div>
            {group && (
              <>
                <p>{r.mission}</p>
                <div className="row wrap">
                  {r.memberRoles.map((k) => (
                    <div key={k} className="row chip">
                      <IP id={k} />
                      {s.neurons.find((n) => n.role === k)?.name || k}
                      {k === r.leadRole && <em>主岗</em>}
                    </div>
                  ))}
                </div>
                <details>
                  <summary>协作步骤与验收标准</summary>
                  <p>{r.sop}</p>
                </details>
              </>
            )}
            <div className="bindings">
              {s.admin ? (
                Object.keys(roleNames).map(
                  (key) =>
                    !!r.policy?.[key].length && (
                      <div key={key}>
                        <small>{uiText(roleNames[key])}</small>
                        {r.policy[key]
                          .map(
                            (id) =>
                              s.people.find((p) => p.id === id)?.name ||
                              "已停用",
                          )
                          .join("、")}
                      </div>
                    ),
                )
              ) : (
                <p>我的职责　{r.duties.map((k) => uiText(roleNames[k])).join("、")}</p>
              )}
              {!r.rev && <small>暂未分配人员</small>}
            </div>
            <div className="row end">
              {s.admin && (
                <button onClick={() => onEdit(r)}>
                  <Settings2 />
                  配置协同
                </button>
              )}
              {r.canStart && (
                <button className="dark" onClick={() => onStart(r)}>
                  发起任务
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {!items.length && (
        <div className="empty">暂无可用{group ? "神经节" : "神经元"}</div>
      )}
    </>
  );
}
