import { useState } from "react";
import { X } from "lucide-react";
import { modes } from "../Resources";
const local = (d) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
const cells = (line) =>
  line
    .trim()
    .split(/[,\t，]/)
    .map((c) => c.trim());
const lines = (v) => v.trim().split(/\r?\n/).filter(Boolean).map(cells);
// Short, comma-free names for the paste format. Existing sheets still use
// the original field codes, which are also the server's canonical values.
const metricNames = {
  live: "直播转化",
  media: "广告投产",
  finance: "净贡献",
  sales: "销量变化",
  refund: "退款占比",
};
const metricCodes = new Map(Object.entries(metricNames).map(([code, name]) => [name, code]));
function parse(v, code) {
  if (typeof v !== "string" || !v.trim() || !/^\d+(\.\d{1,2})?$/.test(v))
    throw Error(code + " 的数字有误，金额最多两位小数");
  return Number(v);
}
export function Values({ kind, fields, values = [] }) {
  return (
    <div className="shopFields" key={kind}>
      {fields[kind].map((name, i) => (
        <label key={name}>
          {name}
          <input
            name={"v" + i}
            min="0"
            type="number"
            step={name.includes("元") ? "0.01" : "1"}
            required
            defaultValue={values[i]}
          />
        </label>
      ))}
    </div>
  );
}
export function AgencyEdit({ s, modal, cancel, submit, busy }) {
  const { stores, labels, fields } = s.agency,
    m = modal.merchant;
  const allowed = s.resources.filter((r) => r.canStart);
  const [batch, setBatch] = useState(false),
    [error, fail] = useState("");
  const [scene, select] = useState(modal.r?.scene ?? allowed[0]?.scene);
  const [kind, change] = useState("live"),
    [raw, edit] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const resource = allowed.find((r) => r.scene === scene);
  const rows = raw.trim() ? lines(raw) : [];
  const reset = () => {
    fail("");
    setKey(crypto.randomUUID());
  };
  const handle = async (e) => {
    e.preventDefault();
    fail("");
    try {
      const form = new FormData(e.currentTarget);
      const get = (k) => form.get(k);
      const owner = get("owner");
      const items = m
        ? batch
          ? rows.map(([merchant, name, code, category, ...rest]) => {
              if (rest.length || !category)
                throw Error("每行请填写商家、店名、编号、品类四列");
              return { merchant, name, code, category, owner };
            })
          : [
              {
                id: m.id,
                rev: m.rev,
                name: get("shop"),
                merchant: get("merchant"),
                code: get("code"),
                owner,
                category: get("category"),
                active: get("active") === "on",
              },
            ]
        : (batch
            ? rows
            : [
                [
                  get("store"),
                  kind,
                  resource?.name,
                  ...fields[kind].map((_, i) => get("v" + i)),
                ],
              ]
          ).map(([code, metric, name, ...v], i) => {
            const type = metricCodes.get(metric) ?? metric;
            const store = stores.find((x) => x.code === code && x.canStart);
            const r = allowed.find((x) => x.name === name);
            if (
              !store ||
              !r ||
              !Object.hasOwn(fields, type) ||
              v.length !== fields[type].length
            )
              throw Error(
                "第 " + (i + 1) + " 行的店铺、岗位、任务类型或数据列不匹配",
              );
            const roles =
              !batch && r.version ? form.getAll("roles") : undefined;
            return {
              store: store.id,
              storeRev: store.rev,
              kind: type,
              scene: r.scene,
              rev: r.rev,
              roles,
              period: get("period"),
              priority: get("priority"),
              due: new Date(get("due")).toISOString(),
              values: v.map((x) => parse(x, code)),
            };
          });
      const ok = await submit(m ? "merchant" : "dispatch", {
        items,
        requestId: key,
      });
      if (!ok) fail("未保存，请根据提示核对内容。");
    } catch (e) {
      fail(e.message);
    }
  };
  const start = stores.filter((x) => x.canStart);
  return (
    <div className="shade">
      <div className="dialog shopEdit" role="dialog" aria-modal="true">
        <div className="row spread">
          <h2>{m ? (m.id ? "编辑店铺" : "新增商家") : "发起任务"}</h2>
          <button aria-label="关闭" onClick={cancel}>
            <X />
          </button>
        </div>
        <form onSubmit={handle} onChange={reset}>
          {!m?.id && (
            <div className="row">
              <button
                type="button"
                className={!batch ? "active" : ""}
                onClick={() => {
                  reset();
                  setBatch(false);
                }}
              >
                逐项填写
              </button>
              <button
                type="button"
                className={batch ? "active" : ""}
                onClick={() => {
                  reset();
                  setBatch(true);
                }}
              >
                批量录入
              </button>
            </div>
          )}
          {m ? (
            <>
              <label>
                店铺负责人
                <select required name="owner" defaultValue={m.owner || ""}>
                  <option value="">选择组织成员</option>
                  {s.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {batch ? (
                <small>
                  每行一店，最多 50
                  家。依次填写商家名称、店铺名称、店铺编号、品类，列间以逗号或制表符分隔。
                </small>
              ) : (
                <>
                  <div className="shopFields">
                    {[
                      ["商家名称", "merchant", m.merchant],
                      ["店铺名称", "shop", m.name],
                      ["店铺编号", "code", m.code],
                      ["经营品类", "category", m.category],
                    ].map(([label, name, value]) => (
                      <label key={name}>
                        {label}
                        <input
                          name={name}
                          required
                          defaultValue={value}
                          placeholder={
                            name === "code" ? "例如 DP01" : undefined
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <label className="row">
                    <input
                      name="active"
                      type="checkbox"
                      defaultChecked={m.active !== false}
                    />
                    启用店铺
                  </label>
                </>
              )}
            </>
          ) : (
            <>
              <div className="shopFields">
                <label>
                  统计日期
                  <input
                    required
                    name="period"
                    type="date"
                    defaultValue={local(new Date()).slice(0, 10)}
                  />
                </label>
                <label>
                  截止时间
                  <input
                    required
                    name="due"
                    type="datetime-local"
                    defaultValue={local(new Date(Date.now() + 864e5)).slice(
                      0,
                      16,
                    )}
                  />
                </label>
                <label>
                  优先级
                  <select name="priority">
                    <option value="medium">普通</option>
                    <option value="high">优先</option>
                  </select>
                </label>
              </div>
              {batch ? (
                <>
                  <small>
                    每行一张单，最多 30
                    张。依次填写店铺编号、指标名称、执行岗位或神经节名称、对应的指标数字。列间用逗号或制表符。神经节批量派单会调度该组全部岗位。
                  </small>
                  <div className="shopExample">
                    {Object.entries(fields).map(([k, v]) => (
                      <small key={k}>
                        {metricNames[k] ?? labels[k]}　{v.join("，")}
                      </small>
                    ))}
                    <small>
                      可选岗位　{allowed.map((x) => x.name).join("、")}
                    </small>
                  </div>
                </>
              ) : (
                <>
                  <label>
                    商家与店铺
                    <select
                      name="store"
                      required
                      defaultValue={modal.store?.code || ""}
                    >
                      <option value="">选择负责的店铺</option>
                      {start.map((x) => (
                        <option value={x.code} key={x.id}>
                          {x.merchant} · {x.name}（{x.code}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    任务目标
                    <select
                      value={kind}
                      onChange={(e) => change(e.target.value)}
                    >
                      {Object.entries(labels).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    执行岗位或神经节
                    <select
                      required
                      value={scene}
                      onChange={(e) => select(e.target.value)}
                    >
                      {allowed.map((x) => (
                        <option key={x.scene} value={x.scene}>
                          {x.name} · {modes[x.mode]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {resource?.version && (
                    <div key={scene}>
                      <small>
                        选中主岗及至少一名协同岗，全部岗位核对通过后交付。
                      </small>
                      <div className="row wrap">
                        {resource.memberRoles.map((k) => (
                          <label className="row" key={k}>
                            <input
                              name="roles"
                              type="checkbox"
                              value={k}
                              defaultChecked
                            />
                            {s.neurons.find((u) => u.role === k)?.name}
                            {k === resource.leadRole ? " · 主岗" : ""}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <Values kind={kind} fields={fields} />
                </>
              )}
              <small>
                仅用于脱敏演练。每单核验店铺、指标、执行凭据和计算结果。金额原值限本机，模型只接收指标和岗位。
              </small>
            </>
          )}
          {batch && (
            <>
              <label>
                批量内容
                <textarea
                  rows="5"
                  required
                  value={raw}
                  onChange={(e) => edit(e.target.value)}
                  placeholder={
                    m
                      ? "云岚服饰,云岚旗舰店,DP01,女装"
                      : "DP01,直播转化,直播运营,3000,600,30"
                  }
                />
              </label>
              <small>已识别 {rows.length} 行，全部通过检查后一次提交。</small>
            </>
          )}
          {error && (
            <p role="alert" className="noticeError">
              {error}
            </p>
          )}
          <footer>
            <button type="button" onClick={cancel}>
              取消
            </button>
            <button
              className="dark"
              disabled={busy || !!(batch && !rows.length)}
            >
              {busy
                ? "提交中…"
                : m
                  ? "保存商家"
                  : batch
                    ? "确认派单（" + rows.length + "）"
                    : "确认派单"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
