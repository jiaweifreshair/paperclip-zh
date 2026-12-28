import { useState } from "react";
import { BadgeCheck, ChartNoAxesCombined, ListChecks, Store, Plus } from "lucide-react";
import { uiText } from "@/i18n/workbench";
import { deliveryChecks, executions, summarize } from "./task-metrics";
import { phase, number } from "./Tasks";

export const operationsNav = [
  ["merchants", "商家管理", Store],
  ["operations", "任务中心", ListChecks],
  ["quality", "交付校验", BadgeCheck],
  ["efficiency", "人效统计", ChartNoAxesCombined],
];

function Merchants({ s, busy, act, drill }) {
  const [edit, select] = useState(null);
  const [query, search] = useState("");
  const matches = s.merchants.filter((m) => m.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="panel operations">
      <div className="row spread wrap">
        <div>
          <h2>商家管理</h2>
          <small>每家店指定一位运营负责人。停用后保留历史任务。</small>
        </div>
        <div className="row wrap">
          <input
            type="search"
            placeholder="搜索商家"
            aria-label="搜索商家"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <button className="dark" onClick={() => select({ active: true, rev: 0 })}>
            <Plus />
            新增商家
          </button>
        </div>
      </div>
      {edit && (
        <form
          key={edit.id ?? "new"}
          className="row wrap merchant-editor"
          onSubmit={async (event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            if (
              await act("merchant", {
                id: edit.id,
                rev: edit.rev,
                name: fields.get("name"),
                owner: fields.get("owner"),
                active: fields.get("active") === "yes",
              })
            ) {
              select(null);
              search("");
            }
          }}
        >
          <label>
            商家名称
            <input name="name" defaultValue={edit.name} required minLength={2} maxLength={64} />
          </label>
          <label>
            运营负责人
            <select required name="owner" defaultValue={edit.owner || ""}>
              <option value="">选择组织成员</option>
              {s.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            营业状态
            <select name="active" defaultValue={edit.active ? "yes" : "no"}>
              <option value="yes">启用</option>
              <option value="no">停用</option>
            </select>
          </label>
          <button disabled={busy} className="dark" type="submit">
            保存商家
          </button>
          <button disabled={busy} type="button" onClick={() => select(null)}>
            取消
          </button>
        </form>
      )}
      <div className="op-table">
        <table>
          <thead>
            <tr>
              <th>商家名称</th>
              <th>运营负责人</th>
              <th>状态</th>
              <th>任务数</th>
              <th>已交付</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((m) => {
              const a = summarize(s.tasks.filter((t) => t.merchantId === m.id));
              return (
                <tr key={m.id}>
                  <td>
                    <b>{m.name}</b>
                  </td>
                  <td>{s.people.find((p) => p.id === m.owner)?.name || uiText("需重新分配")}</td>
                  <td>{m.active ? "已启用" : "已停用"}</td>
                  <td>{a.tasks}</td>
                  <td>{a.delivered}</td>
                  <td>
                    <div className="row">
                      <button onClick={() => select(m)}>编辑</button>
                      <button onClick={() => drill(m.id)}>查看任务</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!matches.length && <p className="empty">暂无匹配商家</p>}
    </div>
  );
}

function Totals({ tasks }) {
  const a = summarize(tasks);
  return (
    <div className="op-totals">
      {[
        ["商家数", a.merchants],
        ["任务数", a.tasks],
        ["待处理", a.pending],
        ["已交付", a.delivered],
        ["参与神经元", a.agents],
        ["执行次数", a.runs],
      ].map(([label, value]) => (
        <div key={label}>
          <small>{uiText(label)}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

export function Operations({ s, nav, busy, act, showTask, initialMerchant = "", go }) {
  const [shop, filter] = useState(initialMerchant);
  const [owner, setOwner] = useState("");
  const [agent, setAgent] = useState("");
  const [status, setStatus] = useState("");
  const [query, search] = useState("");
  const [editing, edit] = useState(null);
  const [flagged, flag] = useState(false);
  const quality = nav === "quality";
  const stats = nav === "efficiency";
  if (nav === "merchants") return <Merchants {...{ s, busy, act }} drill={(id) => go("operations", id)} />;
  const creators = new Map(s.tasks.map((t) => [t.createdBy, t.trace[0]?.actor || uiText("已离开组织")]));
  const agents = new Map(s.tasks.flatMap(executions).map((r) => [r.id, r.actor]));
  const tasks = s.tasks.filter(
    (t) =>
      (!shop || (shop === "unassigned" ? !t.merchantId : t.merchantId === shop)) &&
      (!owner || t.createdBy === owner) &&
      (!status || t.phase === status) &&
      (!agent || executions(t).some((r) => r.id === agent)) &&
      (!quality || !flagged || deliveryChecks(t).length) &&
      [t.id, t.name, t.title, t.merchantName]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase().replace(/^#/, "")),
  );
  return (
    <div className="panel operations">
      <h2>{uiText(operationsNav.find((x) => x[0] === nav)[1])}</h2>
      <small>
        {stats
          ? "按发起人统计。重做只增加执行次数，已交付包括验收与自动交付。首轮交付率以已交付任务为分母。"
          : quality
            ? "核对本轮岗位回执、汇总、销量计算及验收记录。文案内容仍需人工判断。"
            : "按发起人、商家或神经元查看协同任务。关联商家不改变原始交付和验收记录。"}
      </small>
      <div className="row wrap op-filters">
        <input
          type="search"
          placeholder="任务编号或内容"
          aria-label="任务编号或内容"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="按商家筛选" value={shop} onChange={(e) => filter(e.target.value)}>
          <option value="">全部商家</option>
          <option value="unassigned">未关联商家</option>
          {s.merchants.map((m) => (
            <option value={m.id} key={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <select aria-label="按发起人筛选" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">全部发起人</option>
          {[...creators].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label="按神经元筛选" value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">全部神经元</option>
          {[...agents].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label="按任务状态筛选" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {[...new Set(s.tasks.map((t) => t.phase))].map((k) => (
            <option key={k} value={k}>
              {uiText(phase[k])}
            </option>
          ))}
        </select>
        {quality && (
          <button aria-pressed={flagged} className={flagged ? "active" : ""} onClick={() => flag(!flagged)}>
            仅看待核项
          </button>
        )}
      </div>
      <Totals tasks={tasks} />
      {!tasks.length ? (
        <p className="empty">暂无匹配任务</p>
      ) : (
        <div className="op-table">
          <table>
            {stats ? (
              <>
                <thead>
                  <tr>
                    <th>发起人</th>
                    <th>商家数</th>
                    <th>任务数</th>
                    <th>神经元数</th>
                    <th>执行次数</th>
                    <th>退回过</th>
                    <th>已交付</th>
                    <th>首轮交付率</th>
                  </tr>
                </thead>
                <tbody>
                  {[...new Set(tasks.map((t) => t.createdBy))].map((id) => {
                    const a = summarize(tasks.filter((t) => t.createdBy === id));
                    return (
                      <tr key={id}>
                        <td>{creators.get(id)}</td>
                        <td>{a.merchants}</td>
                        <td>{a.tasks}</td>
                        <td>{a.agents}</td>
                        <td>{a.runs}</td>
                        <td>{a.returned}</td>
                        <td>{a.delivered}</td>
                        <td>{a.delivered ? ((100 * a.first) / a.delivered).toFixed(1) + "%" : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </>
            ) : (
              <>
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>发起人</th>
                    <th>状态</th>
                    <th>轮次</th>
                    <th>{quality ? "本轮校验" : "关联商家"}</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => {
                    const issues = quality ? deliveryChecks(t) : [];
                    return (
                      <tr key={t.id} data-task={number(t)}>
                        <td>
                          <button className="op-detail" onClick={() => showTask(t.id)}>
                            #{number(t)} · {t.name}
                          </button>
                          <small className="op-title" title={t.title}>
                            {t.title}
                          </small>
                        </td>
                        <td>{creators.get(t.createdBy)}</td>
                        <td>{uiText(phase[t.phase])}</td>
                        <td>{t.round}</td>
                        <td>
                          {quality ? (
                            <span className={issues.length ? "op-warn" : "op-ok"}>
                              {issues.length ? issues.map(uiText).join(" · ") : "回执校验通过"}
                            </span>
                          ) : editing?.id === t.id ? (
                            <form
                              className="row"
                              onSubmit={async (event) => {
                                event.preventDefault();
                                const merchantId = new FormData(event.currentTarget).get("merchant") || null;
                                const merchant = s.merchants.find((m) => m.id === merchantId);
                                if (
                                  await act("link-merchant", {
                                    caseId: t.id,
                                    merchantId,
                                    merchantRev: merchant?.rev,
                                    classificationRev: editing.classificationRev,
                                  })
                                )
                                  edit(null);
                              }}
                            >
                              <select name="merchant" aria-label="选择商家" defaultValue={t.merchantId || ""}>
                                <option value="">未关联商家</option>
                                {s.merchants
                                  .filter(
                                    (m) => m.id === t.merchantId || (m.active && m.owner === t.createdBy),
                                  )
                                  .map((m) => (
                                    <option value={m.id} key={m.id}>
                                      {m.name}
                                    </option>
                                  ))}
                              </select>
                              <button disabled={busy} type="submit">
                                确定
                              </button>
                              <button type="button" onClick={() => edit(null)}>
                                取消
                              </button>
                            </form>
                          ) : (
                            <button onClick={() => edit(t)}>{t.merchantName || uiText("关联商家")}</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
