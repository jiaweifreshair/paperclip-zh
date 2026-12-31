import { check } from "../services/collaboration/errors.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const kinds = new Set(["profile", "plan", "remember", "forget", "saveTask", "setTask", "removeTask", "dispatch", "skill.selected", "tool.started", "tool.verified", "tool.failed", "tool.uncertain"]);

// These records are audit evidence of actual actions, not a copy of the
// assistant's conversation or arbitrary model output. Normalize an explicit
// allowlist; never persist prompts, reference text, cookies, or whole receipts.
export function eventDetails(event) {
  check(kinds.has(event.kind) && uuid.test(event.eventId));
  const details = {};
  const id = (name, value) => {
    check(typeof value === "string" && uuid.test(value));
    details[name] = value;
  };
  if (event.kind === "remember" || event.kind === "forget")
    id("memoryId", event.memoryId);
  if (["saveTask", "setTask", "removeTask"].includes(event.kind)) {
    id("taskId", event.taskId);
    check(Number.isSafeInteger(event.revision) && event.revision > 0);
    details.revision = event.revision;
    if (event.kind !== "removeTask") {
      check(["todo", "done"].includes(event.status));
      details.status = event.status;
    }
  }
  if (event.kind === "dispatch") {
    id("issueId", event.issueId);
    if (event.receipt?.caseId !== undefined) id("caseId", event.receipt.caseId);
  }
  if (event.kind === "skill.selected" || event.kind.startsWith("tool.")) {
    id("runId",event.runId);
    for (const field of ["skillId","skillVersion","tool"]) {
      check(typeof event[field] === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(event[field]));
      details[field] = event[field];
    }
    if(event.kind==="tool.verified") id("taskId",event.taskId);
  }
  return details;
}

export async function appendEvents(tx, owner, events) {
  for (const event of events) {
    const details = eventDetails(event);
    await tx.unsafe(
      "insert into public.zm_assistant_event(owner,event_id,kind,occurred_at,details) values ($1,$2,$3,$4,$5::text::jsonb) on conflict(owner,event_id) do nothing",
      [owner,event.eventId,event.kind,event.createdAt,JSON.stringify(details)],
    );
  }
}

export function eventJournal(tx, owner) {
  return {
    async wasMemoryRetired(id) {
      check(uuid.test(id));
      const [row] = await tx.unsafe(
        "select exists(select 1 from public.zm_assistant_event where owner=$1 and kind='forget' and details->>'memoryId'=$2) as retired",
        [owner,id],
      );
      return row?.retired === true;
    },
  };
}
