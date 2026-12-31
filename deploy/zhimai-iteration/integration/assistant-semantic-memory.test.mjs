import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createMemoryIndex,principal } from "../../../server/src/jeecg/assistant-memory.mjs";

const python=process.env.ZM_TEST_MEM0_PYTHON, embeddingDir=process.env.ZM_TEST_EMBEDDING_DIR;
test("local multilingual model + real Mem0 finds paraphrase without shared lexical bigrams, never another owner's rows",{skip:!python||!embeddingDir},async t=>{
  const index=createMemoryIndex(python,{embeddingDir,timeout:30000});
  t.after(index.close);
  const companyId=randomUUID();
  const ctx={issuer:"https://test.invalid",tenant:1,companyId,memberId:"A"};
  const relevant={id:randomUUID(),text:"会议纪要采用英文撰写"};
  const distractor={id:randomUUID(),text:"登录验证码过期后刷新"};
  const hits=await index.search(principal(ctx),[relevant,distractor],"请用哪种语言整理开会记录？");
  assert.equal(hits[0]?.id,relevant.id);
  assert.deepEqual(await index.search(principal({...ctx,memberId:"B"}),[],"请用哪种语言整理开会记录？"),[]);
  assert.deepEqual(await index.search(principal(ctx),[distractor],"请用哪种语言整理开会记录？"),[]);
});
test("configured embedding model missing fails closed instead of silently advertising semantic recall",{skip:!python},async t=>{
  const index=createMemoryIndex(python,{embeddingDir:"/nonexistent/semantic-model",timeout:10000});
  t.after(index.close);
  await assert.rejects(index.search("a".repeat(64),[{id:randomUUID(),text:"测试"}],"测试"),{status:503});
});
