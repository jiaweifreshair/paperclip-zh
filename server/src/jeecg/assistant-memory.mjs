import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { UserError, check } from "../services/collaboration/errors.mjs";
import { appendEvents, eventJournal } from "./assistant-event-journal.mjs";

export const fingerprint = (data) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");

// The organization, directory issuer and stable member ID all come from the
// verified session. A device session and a board session share this namespace.
export function principal({ issuer, tenant, companyId, memberId }) {
  check(
    typeof issuer === "string" &&
      issuer &&
      Number.isSafeInteger(tenant) &&
      tenant > 0 &&
      typeof companyId === "string" &&
      companyId &&
      typeof memberId === "string" &&
      memberId,
  );
  return fingerprint([
    "zhimai-personal-v1",
    issuer,
    tenant,
    companyId,
    memberId,
  ]);
}

// The row lock also covers the permission recheck before dispatch. Keep the
// audit trail free of prompts and excerpts. Never give the child DB credentials.
export function personalStore(sql) {
  return async function use(owner, fn) {
    try {
      return await sql.begin(async (tx) => {
        await tx.unsafe(
          "insert into public.zm_personal_assistant(owner) values ($1) on conflict do nothing",
          [owner],
        );
        const [row] = await tx.unsafe(
          "select snapshot from public.zm_personal_assistant where owner=$1 for update nowait",
          [owner],
        );
        const before = JSON.stringify(row.snapshot);
        const previousIds = new Set(row.snapshot.events.map((event) => event.eventId).filter(Boolean));
        const result = await fn(row.snapshot, eventJournal(tx, owner));
        const newEvents = row.snapshot.events.filter((event) => event.eventId && !previousIds.has(event.eventId)).reverse();
        await appendEvents(tx, owner, newEvents);
        const after = JSON.stringify(row.snapshot);
        // postgres.js already serializes a jsonb-typed parameter. Bind the
        // pre-serialized JSON as text to avoid wrapping it as a JSON string.
        if (before !== after)
          await tx.unsafe(
            "update public.zm_personal_assistant set snapshot=$2::text::jsonb,updated_at=now() where owner=$1",
            [owner, after],
          );
        return result;
      });
    } catch (e) {
      if (e.code === "55P03")
        throw new UserError(409, "另一台设备正在操作，请稍后重试。");
      throw e;
    }
  };
}

// Serialize the small in-memory indexes. A timed-out or malformed reply
// terminates this child. A late line must never satisfy another user's query.
export function createMemoryIndex(python, options = {}) {
  check(
    typeof python === "string" && isAbsolute(python),
    "请配置独立的 Mem0 Python 环境。",
  );
  if (options.embeddingDir !== undefined)
    check(typeof options.embeddingDir === "string" && isAbsolute(options.embeddingDir),
      "请配置本地语义模型绝对路径。");
  const worker =
    options.worker ??
    fileURLToPath(
      new URL("../../../deploy/zhimai-memory/worker.py", import.meta.url),
    );
  let child,
    current,
    pending = 0,
    queue = Promise.resolve(),
    closed = false;
  function closeChild(proc) {
    if (child !== proc) return;
    child = undefined;
    proc.kill();
    if (current) current.finish(null);
  }
  function open() {
    const proc = spawn(python, ["-I", "-B", "-u", worker], {
      cwd: "/",
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        ...(options.embeddingDir ? {ZM_ASSISTANT_EMBEDDING_DIR:options.embeddingDir} : {}),
        PATH: "/usr/bin:/bin",
        MEM0_TELEMETRY: "False",
        OPENBLAS_NUM_THREADS: "1",
        OMP_NUM_THREADS: "1",
      },
    });
    child = proc;
    for (const stream of [proc, proc.stdin, proc.stdout])
      stream.on("error", () => closeChild(proc));
    proc.on("exit", () => closeChild(proc));
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (line) => {
      if (child !== proc) return;
      if (!current || (current.buffer += line).length > 2048)
        return closeChild(proc);
      if (!current.buffer.includes("\n")) return;
      try {
        const { ids } = JSON.parse(current.buffer);
        if (
          !Array.isArray(ids) ||
          ids.length > 5 ||
          ids.length !== new Set(ids).size ||
          ids.some((id) => !current.ids.has(id))
        )
          return closeChild(proc);
        current.finish(ids);
      } catch {
        closeChild(proc);
      }
    });
    return proc;
  }
  const unavailable = () =>
    new UserError(503, "个人记忆索引暂不可用，请稍后重试。");
  function search(owner, memories, query) {
    if (
      closed ||
      pending >= 8 ||
      !/^[0-9a-f]{64}$/.test(owner) ||
      memories.length > 50
    )
      return Promise.reject(unavailable());
    ++pending;
    const next = queue
      .then(
        () =>
          new Promise((resolve, reject) => {
            if (closed) return reject(unavailable());
            const proc = child ?? open();
            const timer = setTimeout(
              () => closeChild(proc),
              options.timeout ?? 20000,
            );
            current = {
              buffer: "",
              ids: new Set(memories.map((m) => m.id)),
              finish(ids) {
                clearTimeout(timer);
                current = undefined;
                if (!ids) return reject(unavailable());
                resolve(ids.map((id) => memories.find((m) => m.id === id)));
              },
            };
            proc.stdin.write(
              JSON.stringify({
                owner,
                memories: memories.map(({ id, text }) => ({ id, text })),
                query,
              }) + "\n",
            );
          }),
      )
      .finally(() => {
        --pending;
      });
    queue = next.catch(() => {});
    return next;
  }
  return {
    search,
    close() {
      closed = true;
      if (child) closeChild(child);
    },
  };
}
