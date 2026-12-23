import { expect, it } from "vitest";
import type { Agent, CompactIssue } from "@paperclipai/shared";
import type { LiveRunForIssue } from "../api/heartbeats";
import { currentHandoff, describeSeats, recordsFor, seatsFor, caseStatus, type BusinessPlan, type WorkCase } from "./zhimai-work";

const steps = [
  { agentId: "one", role: "ops", roleName: "运营总助", code: "E03", name: "测算" },
  { agentId: "two", role: "product", roleName: "商品运营", code: "F13", name: "分配" },
];
const plan = { scene: "trade", name: "经营", steps } as BusinessPlan;
const agents = steps.map(step => ({ id: step.agentId, status: "idle", companyId: "team" })) as Agent[];
const item: WorkCase = {
  id: "a", state: "done", updated: "2026-01-01T01:00:10Z", scene: "trade", preflight: true,
  steps: steps.map((s,i) => ({code:s.code, agentId:s.agentId, at: "2026-01-01T01:00:0" + i + "Z", kind:"evidence", runId:s.agentId})),
};
const idle = seatsFor("team", [plan], agents, [], true);

it("uses the organization's published seats exactly once and ignores names, other companies and departed agents", () => {
  const other = { ...agents[0]!, companyId:"other" };
  const gone = { ...agents[1]!, status:"terminated" as const };
  expect(seatsFor("team", [plan], [other, gone], [], true)).toEqual([]);
  expect(seatsFor("team", [plan, plan], agents, [], true).map(s=>s.role)).toEqual(["ops","product"]);
});

it("only links explicit handoffs to a previous run on the same record", () => {
  const received = { ...item, steps: [item.steps[0]!, { ...item.steps[1]!, incoming:"one" }] };
  const detached = { ...received, steps: received.steps.slice(1) };
  const records = recordsFor([plan], [item, received, detached]);
  expect(records.map(row=>row.trail.at(-1)?.from?.agentId)).toEqual([undefined,"one",undefined]);
  expect(describeSeats(idle, records, [], true).every(s => !s.working && !s.waiting)).toBe(true);
});

it("separates a formal material request from finished preflight work, including on a role change", () => {
  const need = { ...item, preflight:false, state:"need" as const, code:"E03", agentId:"one", steps:[] };
  const records = recordsFor([plan], [item, need, {...need, agentId:"two"}]);
  expect(records).toHaveLength(2);
  expect(describeSeats(idle, records, [], true)[0]).toMatchObject({ status:"待补资料", detail:"测算", waiting:true, working:false });
  expect(caseStatus({...need,state:"review",approval:"pending"})).toBe("待审批");
  expect(caseStatus({...need,state:"review"})).toBe("待核验");
});

it("never animates historical, queued, paused or disconnected runs as live work", () => {
  const run = {id:"run",agentId:"one",status:"running"} as LiveRunForIssue;
  expect(seatsFor("team",[plan],agents,[run],true)[0]?.working).toBe(true);
  expect(seatsFor("team",[plan],agents,[run],false)[0]?.working).toBe(false);
  expect(seatsFor("team",[plan],agents,[{...run,status:"queued"}],true)[0]?.working).toBe(false);
  expect(seatsFor("team",[plan],agents,[{...run,finishedAt:item.updated}],true)[0]?.working).toBe(false);
  expect(seatsFor("team",[plan],[{...agents[0]!,status:"paused"}],[run],true)[0]?.working).toBe(false);
  const issue = {status:"in_progress",assigneeAgentId:"one",title:"工作"} as CompactIssue;
  expect(describeSeats(idle,[],[issue],true)[0]).toMatchObject({working:false,detail:"工作"});
});

it("processing requires a verified live run for its exact step", () => {
  const pending = {...item, state:"processing" as const, agentId:"one", code:"E03", steps:[]};
  const rows = recordsFor([plan],[{...pending,activeRunId:"r"}]);
  expect(describeSeats(idle,recordsFor([plan],[pending]),[],true)[0]?.working).toBe(false);
  expect(describeSeats(idle,rows,[],true)[0]).toMatchObject({working:true,detail:"E03 测算"});
  expect(describeSeats(idle,rows,[],false)[0]).toMatchObject({working:false,status:"待同步"});
});

it("requires the actual receiver to acknowledge the immediately preceding receipt while running", () => {
  const active: WorkCase = { ...item, state: "processing", steps: item.steps.slice(0, 1), code: "F13",
    agentId: "two", activeRunId: "run2", activeIncoming: "one" };
  const check = (other: Partial<WorkCase>) => currentHandoff(recordsFor([plan], [{ ...active, ...other }])[0]!);
  expect(check({})).toBe(steps[0]);
  expect(check({ activeIncoming: undefined })).toBeUndefined();
  expect(check({ activeIncoming: "different" })).toBeUndefined();
  expect(check({ state: "done" })).toBeUndefined();
  expect(check({ activeRunId: "one" })).toBeUndefined();
  expect(check({ activeRunId: undefined })).toBeUndefined();
  expect(check({ preflight: false })).toBeUndefined();
});
