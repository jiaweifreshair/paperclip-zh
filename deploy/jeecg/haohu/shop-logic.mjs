// Runs inside the assigned Paperclip agent. Only normalized input crosses the bridge.
export const marker = "【智脉商户任务 v1】";
export const labels = {
  sales: "销量变化率",
  live: "进房率、进房支付转化率",
  media: "广告投产比",
  finance: "净贡献率（实付口径）",
  refund: "退款件数占比",
};
export function calculate(k, v) {
  const size = { sales: 2, live: 3, media: 2, finance: 5, refund: 2 }[k];
  if (
    !Array.isArray(v) ||
    !size ||
    v.length !== size ||
    v.some((n) => !Number.isFinite(n) || n < 0 || n > 1e10) ||
    v[0] <= 0
  )
    throw Error("指标输入不完整");
  const [a, b, c] = v;
  if ((k === "live" && (!b || b > a || c > b)) || (k === "refund" && b > a))
    throw Error("样本口径不一致");
  const bp = (x) => Math.round(x * 10000 + 1e-8);
  switch (k) {
    case "sales":
      return [bp(b / a - 1)];
    case "live":
      return [bp(b / a), bp(c / b)];
    case "media":
    case "refund":
      return [bp(b / a)];
    case "finance":
      return [bp(1 - v.slice(1).reduce((n, x) => n + x, 0) / a)];
  }
}
export function display(kind, metrics) {
  const n = metrics.map((x) => (x / 100).toFixed(2) + "%");
  if (kind === "live") return "进房率 " + n[0] + "，进房支付转化率 " + n[1];
  if (kind === "media")
    return (
      "广告投产比 " + (metrics[0] / 10000).toFixed(4).replace(/0{1,2}$/, "")
    );
  return labels[kind] + " " + n[0];
}
