import test from "node:test";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { serve } from "./stdio.mjs";

const tools = [{ name: "plan", inputSchema: { type: "object" } }];
const rpc = (id, method, params) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
const initialized = rpc(undefined, "notifications/initialized");
const init = (protocolVersion = "2025-06-18") =>
  rpc(0, "initialize", {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: "fixture", version: "1" },
  });
const call = (id, args) =>
  rpc(id, "tools/call", { name: "plan", arguments: args });
const start = init() + initialized;

async function session(chunks, invoke = () => ({ ok: true })) {
  const lines = [];
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, _, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  await serve({ tools, invoke, input: Readable.from(chunks), output });
  return lines
    .join("")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test("negotiates versions, lists tools and sends compatible results", async () => {
  for (const protocol of [
    "2025-06-18",
    "2025-03-26",
    "2025-11-25",
    "unknown",
  ]) {
    const actual = protocol === "unknown" ? "2025-06-18" : protocol;
    const data =
      init(protocol) +
      initialized +
      rpc(1, "ping") +
      rpc(2, "tools/list") +
      call("3", { project: "智脉" });
    const bytes = Buffer.from(data.replaceAll("\n", "\r\n"));
    const offset = bytes.indexOf("智") + 1;
    const outputs = await session(
      [bytes.subarray(0, offset), bytes.subarray(offset)],
      async (name, args) => ({ name, ...args }),
    );
    assert.deepEqual(
      outputs.map((o) => o.id),
      [0, 1, 2, "3"],
    );
    assert.ok(outputs.every((o) => o.jsonrpc === "2.0"));
    assert.equal(outputs[0].result.protocolVersion, actual);
    assert.deepEqual(outputs[0].result.capabilities, { tools: {} });
    assert.deepEqual(outputs[1].result, {});
    assert.deepEqual(outputs[2].result.tools, tools);
    const value = { name: "plan", project: "智脉" };
    assert.deepEqual(JSON.parse(outputs[3].result.content[0].text), value);
    assert.deepEqual(
      outputs[3].result.structuredContent,
      protocol === "2025-03-26" ? undefined : value,
    );
  }
});

test("notifications, bad requests and incomplete initialization cannot invoke tools", async () => {
  let calls = 0;
  const messages = [
    initialized,
    call(1),
    init(),
    call(2),
    initialized,
    call(undefined),
    rpc(3, "tools/call", { name: "no-such-tool" }),
    call(4, []),
    call(5, null),
    rpc(6, "missing"),
    call(null),
    call(7),
  ];
  const out = await session(messages, (_, args) => {
    calls++;
    return { args };
  });
  assert.equal(calls, 1);
  assert.deepEqual(
    out.map((o) => o.error?.code),
    [
      -32002,
      undefined,
      -32002,
      -32602,
      -32602,
      -32602,
      -32601,
      -32600,
      undefined,
    ],
  );
  assert.deepEqual(out.at(-1).result.structuredContent, { args: {} });
});

test("limits bytes before parsing and resynchronizes after the next newline", async () => {
  let calls = 0;
  const responses = await session(
    [
      start,
      "{bad\n",
      "[]\n",
      Buffer.from([0xff, 10]),
      Buffer.alloc(1024 * 1024, 32),
      call(1),
      call(2),
      call(3).trim(),
    ],
    () => ({ calls: ++calls }),
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    responses.map((o) => o.error?.code),
    [undefined, -32700, -32600, -32700, -32600, undefined, -32600],
  );
  assert.equal(responses.at(-2).id, 2);
});

test("serializes calls and never replays a duplicate, including after exceptions", async () => {
  const events = [];
  const outputs = await session(
    [
      start +
        call(1, { i: 1 }) +
        call(1, { i: 2 }) +
        call(3, { i: 3 }) +
        call(4, { i: 4 }) +
        call(4, { i: 5 }),
    ],
    async (_, { i }) => {
      events.push(i);
      await setImmediate();
      events.push(-i);
      if (i === 1) throw new Error("failed after write");
      return { ok: true };
    },
  );
  assert.deepEqual(events, [1, -1, 3, -3, 4, -4]);
  assert.equal(outputs[1].result.isError, true);
  assert.equal(outputs[2].error.code, -32600);
  assert.equal(outputs.at(-1).error.code, -32600);
});

test("exposes only a redacted business error and never echoes exceptions or arguments", async () => {
  const args = { note: "raw-input" };
  let attempt = 0;
  const outputs = await session(
    [start, call(1, args), call(2, args), call(3, args)],
    () => {
      attempt++;
      if (attempt === 1) return { error: "存在同名岗位", detail: "raw-detail" };
      if (attempt === 2) throw new Error("raw-exception");
      return { raw: 1n };
    },
  );
  assert.equal(outputs[1].result.content[0].text, "存在同名岗位");
  assert.ok(outputs.slice(1).every((o) => o.result.isError === true));
  assert.doesNotMatch(JSON.stringify(outputs), /raw-|Error:|stack/);
});
