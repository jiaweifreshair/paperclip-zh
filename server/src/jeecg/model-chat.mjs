import { instructionRole } from "../services/collaboration/instruction-role.mjs";
// Directory-managed text conversations. The regular run pipeline owns dispatch,
// cancellation, audit and publishing the answer. No command or tool execution.
export function modelChatAdapter(base, { company, agent, target, token, sensitive, history, request = fetch }) {
  if (!company || !agent || !target?.model || !token || new URL(target.url).protocol !== "https:")
    throw Error("请检查组织、岗位及模型配置");
  const fail = (error) => ({ exitCode: 1, signal: null, timedOut: false, errorMessage: error });
  return {
    ...base,
    async testEnvironment(ctx) {
      if (ctx.companyId !== company || ctx.config?.organizationChat !== agent)
        return base.testEnvironment(ctx);
      return { adapterType: base.type, status: "pass", testedAt: new Date().toISOString(),
        checks: [{ code: "organization_model", level: "info", message: "已配置文本模型 " + target.model + "，请通过对话验证实时响应。" }] };
    },
    async execute(ctx) {
      if (ctx.agent.companyId !== company || ctx.agent.id !== agent) return base.execute(ctx);
      const c = ctx.context, wake = c?.paperclipWake, issue = c?.issueId;
      const id = c?.wakeCommentId ?? c?.commentId;
      const comment = wake?.comments?.find(item => item.id === id);
      if (ctx.config?.organizationChat !== agent || !issue || !id || !c.conversationMode ||
          wake?.issue?.id !== issue || wake.externalChatProvider || !comment ||
          comment.issueId !== issue || comment.authorType !== "user" || comment.deletedAt ||
          comment.bodyTruncated || !comment.body?.trim() || !Number.isInteger(c.conversationSessionGeneration))
        return fail(comment?.bodyTruncated ? "消息过长，请拆分为每条 4000 字符以内再发送。" : "此岗位仅接收当前站内对话的完整文本。");
      const end = { exitCode: 0, signal: null, timedOut: false };
      const final = text => ({ finalResponseDisposition: "final", finalResponseText: text });
      if (sensitive(comment.body))
        return { ...end, resultJson: final("请先移除凭据、联系方式或敏感业务数据，再发送问题。") };
      try {
        const previous = await history(company, agent, issue, id, c.conversationSessionGeneration);
        if (!previous) return fail("会话已变更，请重新发送。");
        const messages = [
          { role: instructionRole(target), content: "你是智脉通用助手。用用户的语言简洁回答，需要计算时给出算式。你只处理文本，不能执行操作、访问业务系统或替用户提交任务。不要索取或透露凭据。" },
          ...previous.filter(item => !sensitive(item.content)),
          { role: "user", content: comment.body },
        ];
        await ctx.onCancellationReady?.();
        const timeout = AbortSignal.timeout(45000);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
        signal.throwIfAborted();
        ctx.onDispatch?.();
        const response = await request(target.url, {
          method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ model: target.model, messages, max_tokens: 2048, temperature: 0.2 }),
        });
        if (!response.ok) return fail("模型服务返回 HTTP " + response.status);
        const data = await response.json();
        const choice = data.choices?.[0], text = choice?.message?.content;
        if (data.model !== target.model || choice?.finish_reason !== "stop" || typeof text !== "string" ||
            !text.trim() || text.length > 12000 || sensitive(text) || text.includes(token))
          return fail("模型未返回可发布的完整文本。");
        const usage = data.usage;
        const counted = [usage?.prompt_tokens, usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0);
        return { ...end, provider: target.provider, model: target.model, billingType: "metered_api",
          ...(counted ? { usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, cachedInputTokens: 0 } } : {}),
          costUsd: null, costStatus: "unpriced", resultJson: final(text.trim()) };
      } catch {
        return fail("模型请求未完成，请稍后重试。");
      }
    },
  };
}

export async function enableModelChat(sql, env) {
  const { getServerAdapter, registerServerAdapter, waitForExternalAdapters } = await import("../adapters/registry.ts");
  const { resolveExecution } = await import("../services/collaboration/execution-config.mjs");
  const { detectSensitiveLeak } = await import("../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts");
  const { target } = resolveExecution({ execution: { runner: "model", model: env.ZM_CHAT_MODEL, tool: "none" } }, false, env);
  // Bounded history. The current user message comes from the host's filtered
  // wake. Never fetch other threads, attachments, earlier sessions or deleted text.
  async function history(company, agent, issue, id, generation) {
    const rows = await sql.unsafe(`
      SELECT m.id, CASE WHEN m.author_agent_id = i.conversation_agent_id THEN 'assistant' ELSE 'user' END AS role,
             left(m.body, 2500) AS content
      FROM public.issues i
      JOIN public.issue_comments w ON w.company_id=i.company_id AND w.issue_id=i.id
        AND w.id=$4 AND w.author_user_id=i.conversation_user_id AND w.deleted_at IS NULL
      JOIN public.issue_comments m ON m.company_id=i.company_id AND m.issue_id=i.id
        AND (m.created_at,m.id)<=(w.created_at,w.id) AND m.deleted_at IS NULL
        AND m.origin='comment'
        AND (i.conversation_boundary_comment_id IS NULL OR (m.created_at,m.id) >
          (SELECT b.created_at,b.id FROM public.issue_comments b WHERE b.company_id=i.company_id
            AND b.issue_id=i.id AND b.id=i.conversation_boundary_comment_id))
        AND ((m.author_user_id=i.conversation_user_id AND m.author_agent_id IS NULL AND m.created_by_run_id IS NULL)
          OR m.author_agent_id=i.conversation_agent_id)
      WHERE i.company_id=$1 AND i.conversation_agent_id=$2 AND i.id=$3 AND i.conversation_session_generation=$5
      ORDER BY m.created_at DESC,m.id DESC LIMIT 9`, [company,agent,issue,id,generation]);
    if (rows[0]?.id !== id) return null;
    return rows.slice(1).reverse().map(({role,content}) => ({role,content}));
  }
  await waitForExternalAdapters();
  const options = {
    company: env.ZM_COMPANY_ID, agent: env.ZM_CHAT_AGENT, target, token: env[target.keyEnv],
    sensitive: detectSensitiveLeak, history,
  };
  registerServerAdapter(modelChatAdapter(getServerAdapter("process"), options));
  return registeredChatInfo(options);
}

// Publish only identifiers of the adapter actually registered at startup. Never
// expose the catalog entry, its credential reference, or arbitrary env values.
export function registeredChatInfo({ company, agent, target, token, sensitive }) {
  const { provider, model } = target;
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (!uuid.test(company) || !uuid.test(agent) || !target.keyEnv || !token?.trim()) return null;
  for (const label of [provider, model]) {
    if (!label || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$/.test(label) ||
        label.includes("//") || label.includes(target.keyEnv) || label.includes(token.trim()) ||
        sensitive(label)) return null;
  }
  return { companyId: company, agentId: agent, provider, model };
}
