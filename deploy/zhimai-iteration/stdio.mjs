import { once } from "node:events";

const versions = ["2025-06-18", "2025-03-26", "2025-11-25"];
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const error = (code, message) => ({ error: { code, message } });
const invalid = () => error(-32600, "Invalid request.");
const badParams = () => error(-32602, "Invalid parameters.");

// Bound the buffer before decoding JSON. Discard a whole oversized line,
// including any valid-looking suffix, before accepting the next request.
async function* frames(input) {
  const buffer = Buffer.alloc(1024 * 1024);
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline;
      const length = end - start;
      if (size + length <= buffer.length) bytes.copy(buffer, size, start, end);
      size += length;
      if (newline < 0) break;
      if (size > buffer.length) yield null;
      else if (size) yield buffer.subarray(0, size);
      size = 0;
      start = end + 1;
    }
  }
  // An unterminated frame might be an interrupted write. Never dispatch it.
  if (size) yield null;
}

function failure(text) {
  return { result: { content: [{ type: "text", text }], isError: true } };
}

export async function serve({
  tools,
  invoke,
  input = process.stdin,
  output = process.stdout,
}) {
  const names = new Set(tools.map((tool) => tool.name));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const seen = new Set();
  let version;
  let ready = false;

  async function reply(id, payload) {
    const line = JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n";
    if (output.write(line) === false) await once(output, "drain");
  }

  async function dispatch({ method, params = {} }) {
    if (!record(params)) return badParams();
    if (method === "ping") return { result: {} };
    if (method === "initialize") {
      if (version) return invalid();
      if (typeof params.protocolVersion !== "string") return badParams();
      version = versions.includes(params.protocolVersion)
        ? params.protocolVersion
        : versions[0];
      return {
        result: {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: "zhimai-iteration", version: "2.4.0" },
        },
      };
    }
    if (!ready) return error(-32002, "Server not initialized.");
    if (method === "tools/list") return { result: { tools } };
    if (method !== "tools/call") return error(-32601, "Method not found.");
    const { name, arguments: args = {} } = params;
    if (!names.has(name) || !record(args)) return badParams();
    try {
      const value = await invoke(name, args);
      if (!record(value)) throw new Error();
      if (Object.hasOwn(value, "error")) {
        // Only 'error' is a caller-approved, redacted business explanation.
        if (typeof value.error !== "string" || !value.error) throw new Error();
        return failure(value.error);
      }
      const text = JSON.stringify(value);
      const result = { content: [{ type: "text", text }] };
      if (version !== "2025-03-26") result.structuredContent = value;
      return { result };
    } catch {
      return failure("调用失败，请先核实当前配置再重试。");
    }
  }

  // Await each dispatch and response before reading another mutating request.
  for await (const frame of frames(input)) {
    if (!frame) {
      await reply(null, invalid());
      continue;
    }
    let request;
    try {
      request = JSON.parse(decoder.decode(frame));
    } catch {
      await reply(null, error(-32700, "Parse error."));
      continue;
    }
    if (
      !record(request) ||
      request.jsonrpc !== "2.0" ||
      typeof request.method !== "string" ||
      "result" in request ||
      "error" in request
    ) {
      await reply(null, invalid());
      continue;
    }
    const { id, method, params } = request;
    if (id === undefined) {
      if (
        version &&
        method === "notifications/initialized" &&
        (params === undefined || record(params))
      )
        ready = true;
      continue;
    }
    if (
      !Number.isSafeInteger(id) &&
      !(typeof id === "string" && id.length <= 256)
    ) {
      await reply(null, invalid());
      continue;
    }
    // Do not evict old IDs. A duplicate may be a retry after an uncertain write.
    if (seen.has(id) || seen.size >= 65536) {
      await reply(
        id,
        error(-32600, "Duplicate request ID or session limit reached."),
      );
      continue;
    }
    seen.add(id);
    await reply(id, await dispatch(request));
  }
}
