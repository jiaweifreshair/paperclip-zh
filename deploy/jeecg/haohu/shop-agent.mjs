// Installed next to the existing Haohu dynamic runner. Uses that run's own checkout.
import { api, getRun, companyId, agentId, runId } from "../paperclip.mjs";
import { grok } from "../../../grok-native.mjs";
import { marker, labels, calculate, display } from "./shop-logic.mjs";
import { safeText } from "./model.mjs";
const names = {
  ops: "运营总助",
  product: "商品运营",
  finance: "财务复核",
  risk: "商务风控",
  creative: "内容策划",
  care: "客服售后",
  logistics: "仓配履约",
  live: "直播运营",
  media: "投放分析师",
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function requireOk(ok) {
  if (!ok) throw Error("本次商家任务与岗位或数据不匹配");
}
export async function runShop(t) {
  requireOk(
    t.companyId === companyId &&
      t.assigneeAgentId === agentId &&
      t.createdByUserId === "local-board" &&
      uuid.test(t.id) &&
      t.description.startsWith(marker + "\n") &&
      t.description.length < 3400,
  );
  const p = JSON.parse(t.description.split("\n")[1]);
  requireOk(
    p.agent === agentId &&
      uuid.test(p.task) &&
      uuid.test(p.store) &&
      Number.isSafeInteger(p.round) &&
      p.round > 0 &&
      Object.hasOwn(names, p.role),
  );
  const metrics = calculate(p.kind, p.normalized);
  const route = "issues/" + t.id;
  async function held() {
    const [run, now] = await Promise.all([getRun(), api(route)]);
    requireOk(
      (run.issueId ?? run.contextSnapshot?.issueId) === t.id &&
        now.companyId === companyId &&
        now.description === t.description &&
        now.assigneeAgentId === agentId &&
        now.status === "in_progress" &&
        now.checkoutRunId === runId,
    );
  }
  if (t.status === "todo" || t.checkoutRunId !== runId)
    await api(route + "/checkout", {
      agentId,
      expectedStatuses: ["todo", "in_progress"],
    });
  await held();
  try {
    const doc = route + "/documents/shop-delivery";
    let baseRevisionId;
    const existing = await api(route + "/documents");
    const prior = existing.find((d) => d.key === "shop-delivery");
    if (prior) {
      const saved = await api(doc);
      const original = saved.document ?? saved;
      const last = JSON.parse(original.body.trim().split("\n").at(-1));
      requireOk(
        original.updatedByAgentId === agentId &&
          original.latestRevisionId &&
          last.agent === agentId &&
          last.issueId === t.id &&
          last.store === p.store &&
          last.task === p.task &&
          last.role === p.role &&
          last.kind === p.kind &&
          (last.round === p.round - 1 || last.round === p.round),
      );
      baseRevisionId = original.latestRevisionId;
    } else requireOk(p.round === 1);
    const result = display(p.kind, metrics);
    const reply = await grok({
      prompt:
        "你为抖音商家做经营诊断。根据岗位和本单已核实指标，给出一句可执行的下一步核对建议，说明要比较的维度。不复述金额、数字、变化或店名，不臆测原因、行业标准，不实际执行动作。只返回 JSON 对象，字段 advice，中文十五到六十字。",
      data: {
        岗位: names[p.role],
        指标: labels[p.kind],
        核算结果: result,
        是否复验: p.round > 1,
      },
    });
    requireOk(reply.id && reply.output > 0 && reply.model);
    const answer = JSON.parse(
      reply.text
        .trim()
        .replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""),
    );
    const advice = safeText(answer.advice, 180);
    requireOk(
      advice.length >= 6 && !/(\d|https?:|已执行|已发出|已投放)/i.test(advice),
    );
    await held();
    const record = {
      ...p,
      metrics,
      advice,
      issueId: t.id,
      runId,
      model: reply.model,
      response: reply.id,
      inputTokens: reply.input,
      outputTokens: reply.output,
    };
    const body = [
      result,
      advice,
      "仅分析，未执行商家操作。",
      JSON.stringify(record),
    ].join("\n\n");
    await api(
      doc,
      {
        baseRevisionId,
        title: names[p.role] + " · 商家交付依据",
        body,
        format: "markdown",
      },
      "PUT",
    );
    const d = await api(doc);
    requireOk((d.document ?? d).body === body);
    await held();
    const review = t.executionPolicy?.stages?.length
      ? {
          reviewRequest: {
            instructions: "请核对本单的商家、指标、岗位交付和计算依据。",
          },
        }
      : { assigneeAgentId: null, assigneeUserId: t.createdByUserId };
    const r = await api(
      route,
      {
        status: "in_review",
        ...review,
        comment: result + "。" + advice + " 仅分析，待校验。",
      },
      "PATCH",
    );
    requireOk(r.status === "in_review");
    return {
      task: p.task,
      round: p.round,
      role: p.role,
      metrics,
      model: reply.model,
      response: reply.id,
      status: r.status,
    };
  } catch (e) {
    await held();
    await api(
      route,
      {
        status: "blocked",
        unblockDescriptor: {
          owner: "board",
          action: "商家交付缺少有效回执，请核对后重试。",
        },
        comment: "岗位交付未通过校验，未进入验收。",
      },
      "PATCH",
    );
    throw Error(
      "商家执行未完成 " + (e.name || "") + " " + String(e.message).slice(0, 75),
    );
  }
}
