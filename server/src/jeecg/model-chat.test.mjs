import { test } from "node:test";
import assert from "node:assert/strict";
import { modelChatAdapter } from "./model-chat.mjs";

function fixture(override = {}) {
  const agent = { companyId: "team", id: "general" };
  const comment = { issueId: "thread", id: "trigger", body: "再加一？", authorType: "user" };
  const calls = [];
  const ctx = {
    agent, config: {organizationChat: agent.id}, authToken: "never-forward",
    context: { conversationMode: true, conversationSessionGeneration: 1,
      issueId: "thread", wakeCommentId: "trigger", paperclipWake: {
        issue: { id: "thread" }, comments: [comment], metadata: "never-forward",
      }},
  };
  const data = {model: override.model ?? "example", choices:[{finish_reason:"stop", message:{content:"21"}}],
    usage: { prompt_tokens: 30, completion_tokens: 1 }};
  const adapter = modelChatAdapter({ type: "process", execute: () => "original" }, {
    company: agent.companyId, agent: agent.id, token:"sample-only", sensitive: value=>value.includes("password"),
    target: { provider: "example", model: "example", url: "https://example.invalid/v1/chat/completions", ...override },
    history: async (...args) => {
      assert.deepEqual(args,["team","general","thread","trigger",1]);
      return [{role:"assistant",content:"20"}];
    },
    request: async (url, options) => { calls.push({url, options}); return Response.json(data); },
  });
  return {run:()=>adapter.execute(ctx), calls, ctx, comment, data};
}
test("uses the board's final-response contract, prior text and isolated provider authorization",async()=>{
  const f=fixture();
  const result=await f.run();
  assert.equal(result.resultJson.finalResponseText,"21");
  assert.equal(result.resultJson.finalResponseDisposition,"final");
  assert.equal(result.usage.inputTokens,30);
  const {options}=f.calls[0];
  assert.equal(options.redirect,"error");
  assert(!JSON.stringify(f.calls).includes("never-forward"));
  assert.deepEqual(JSON.parse(options.body).messages.slice(1).map(x=>x.content),["20","再加一？"]);
  assert(!JSON.stringify(result).includes("sample-only"));
});
test("keeps other tenants and agents on their original adapter",async()=>{
  for(const attr of ["id","companyId"]){const f=fixture();f.ctx.agent[attr]="other";assert.equal(await f.run(),"original");assert.equal(f.calls.length,0)}
});
test("rejects mismatched, deleted, external or truncated messages and cancelled runs before transmission",async()=>{
  for (const change of [f=>f.comment.deletedAt="t",f=>f.comment.issueId="other",f=>f.comment.bodyTruncated=true,
    f=>f.comment.authorType="agent",f=>f.ctx.context.conversationMode=false,f=>f.ctx.context.paperclipWake.externalChatProvider="other",f=>f.ctx.signal=AbortSignal.abort()]){
    const f=fixture();change(f);assert.equal((await f.run()).exitCode,1);assert.equal(f.calls.length,0);
  }
  const f=fixture();f.comment.body="password=x";assert.match((await f.run()).resultJson.finalResponseText,/移除/);assert.equal(f.calls.length,0);
});
test("never publishes incomplete, mismatched or sensitive model output",async()=>{
  for(const change of [d=>d.model="other",d=>d.choices[0].finish_reason="length",d=>d.choices[0].message.content="password=x",d=>d.choices[0].message.content="sample-only"]){
    const f=fixture();change(f.data);assert.equal((await f.run()).exitCode,1);
  }
});

test("reports the length limit without forwarding a partial message", async () => {
  const { ctx, calls, run } = fixture();
  ctx.context.paperclipWake.comments[0].bodyTruncated = true;
  const response = await run();
  assert.match(response.errorMessage, /4000/);
  assert.equal(calls.length, 0);
});

test("only the confirmed 97API endpoint gets a developer instruction", async () => {
  const profile = { provider: "97api", model: "gpt-6.3-astra", url: "https://www.97api.com/v1/chat/completions" };
  for (const [change, expected] of [[{}, "developer"], [{provider: "other"}, "system"],
    [{url:"https://other.invalid/v1/chat/completions"}, "system"], [{model:"other"}, "system"]]) {
    const f = fixture({...profile, ...change});
    assert.equal((await f.run()).exitCode, 0);
    const messages = JSON.parse(f.calls[0].options.body).messages;
    assert.deepEqual(messages.map(m => m.role), [expected, "assistant", "user"]);
  }
});
