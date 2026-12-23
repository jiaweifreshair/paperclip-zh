import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { businessFlowRoutes } from "../routes/business-flows.js";
import { listPlans } from "../services/business-flows.js";
import { readBusinessActivity } from "../services/business-flow-activity.js";

vi.mock("../services/business-flows.js", async (load) => ({
  ...await load<typeof import("../services/business-flows.js")>(), listPlans: vi.fn(),
}));

const listening: Server[] = [];
afterEach(() => {
  for (const instance of listening.splice(0)) instance.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function fixture() {
  const companyId = randomUUID();
  const scene = "example";
  const id = randomUUID();
  const version = "a".repeat(64);
  const at = new Date().toISOString();
  const route = ["A01","A02"].map(code => ({
    code, agentId: randomUUID(), role: "role", roleName: "role", mode: "gate" as const, review: true,
    name: "test", skill: "skill", input: "", output: "", check: "",
  }));
  const plan = { id, scene, version, name: "example", detail: "", steps: route, blocked: [],
    enabled: true, requireSource: true, rev: 1, updatedAt: new Date() };
  vi.mocked(listPlans).mockResolvedValue({companyId, plans: [plan]});
  const runs = route.map(s => ({ id: randomUUID(), status: "succeeded", agentId:s.agentId }));
  const steps = route.map(({agentId,code},i) => ({ agentId, code, kind:"evidence", at,
    runId: runs[i].id, incoming: runs[i-1]?.id }));
  const item = { id:randomUUID(), planId:id, scene, state:"done", updated:at, preflight:true, steps };
  const data = {companyId, version, items:[item]};
  const db = { select: (fields: Record<string,unknown>) => ({
    from: () => ({ where: async () => "status" in fields ? runs : [{ id: companyId }] }),
  }) } as unknown as Parameters<typeof businessFlowRoutes>[0];
  const url = "/api/companies/" + companyId + "/business-flows/activity";
  async function server(source = "local_implicit") {
    vi.stubEnv("PAPERCLIP_DEPLOYMENT_MODE", "local_trusted");
    vi.stubEnv("PAPERCLIP_LOCAL_KNOWLEDGE_ORIGIN", "http://127.0.0.1:3359");
    const app = express();
    app.use((req, _res, next) => {
      req.actor = { type:"board", source, companyIds:[companyId], userId:"board" } as typeof req.actor;
      next();
    });
    app.use("/api", businessFlowRoutes(db));
    const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => { res.sendStatus(err.status ?? 500); };
    app.use(errorHandler);
    const instance = app.listen(0, "127.0.0.1");
    listening.push(instance);
    await once(instance, "listening");
    return instance;
  }
  const read = async (input: unknown = data) => (await readBusinessActivity(db, companyId, input)).items;
  return { data, item, steps, companyId, url, server, read, runs };
}

describe("company flow activity", () => {
  it("accepts only the local board, a single in-flight ticket and the paired company", async () => {
    const { url, companyId, server, data } = fixture();
    const app = await server();
    const callback: number[] = [];
    let auth = "";
    const bridge = vi.fn(async (_url: string, init: RequestInit) => {
      auth = new Headers(init.headers).get("authorization")!;
      for (const route of [url.replace(companyId, randomUUID()), url, url]) {
        const response = await request(app).get(route + "-context").set("authorization", auth);
        callback.push(response.status);
      }
      return Response.json(data);
    });
    vi.stubGlobal("fetch", bridge);
    await request(await server("session")).get(url).expect(403);
    expect(bridge).not.toHaveBeenCalled();
    const r = await request(app).get(url).expect(200);
    expect(callback).toEqual([403, 200, 403]);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body.items[0].steps[1].incoming).toBe(data.items[0].steps[0].runId);
    await request(app).get(url + "-context").set("authorization", auth).expect(403);
    vi.stubGlobal("fetch", async () => Response.json(data));
    await request(app).get(url).expect(502);
  });

  it("rejects foreign companies and unprojected private fields", async () => {
    const {read, data, item} = fixture();
    await expect(read({...data, companyId:randomUUID()})).rejects.toMatchObject({status:502});
    await expect(read({...data,items:[{...item,source:"private"}]})).rejects.toMatchObject({status:502});
    expect(await read({...data,version:"b".repeat(64)})).toEqual([]);
  });

  it("does not infer an upstream receipt or accept an unrelated or failed run", async () => {
    const {read,steps,runs} = fixture();
    steps[1].incoming=randomUUID();
    expect(await read()).toEqual([]);
    Object.assign(steps[1], {incoming: undefined});
    expect((await read())[0].steps[1].incoming).toBeUndefined();
    runs[1].status="failed";
    expect(await read()).toEqual([]);
    runs[1].status="succeeded";
    runs[1].agentId=randomUUID();
    expect(await read()).toEqual([]);
  });

  it("only relays a live handoff when both the received receipt and the running successor agree", async () => {
    const { read, data, item, runs } = fixture();
    runs[1].status = "running";
    const current = { ...item, state: "processing", steps: item.steps.slice(0, 1), code: "A02",
      agentId: runs[1].agentId, activeRunId: runs[1].id, activeIncoming: randomUUID() };
    const snapshot = async () => (await read({ ...data, items: [current] }))[0];
    expect(await snapshot()).not.toHaveProperty("activeIncoming");
    current.activeIncoming = runs[0].id;
    expect(await snapshot()).toMatchObject({ activeIncoming: runs[0].id, activeRunId: runs[1].id });
    runs[1].status = "succeeded";
    expect(await snapshot()).not.toHaveProperty("activeIncoming");
    runs[0].status = "cancelled";
    expect(await snapshot()).toBeUndefined();
  });

  it("only confirms a running, non-cancelled job matching the active role", async () => {
    const {read,data,item,runs} = fixture();
    const current = {...item, state:"processing", steps:[], code:"A01", agentId:runs[0].agentId,
      activeRunId:runs[0].id};
    const action = () => read({...data,items:[current]});
    expect((await action())[0]).not.toHaveProperty("activeRunId");
    runs[0].status="running";
    expect((await action())[0]).toHaveProperty("activeRunId",runs[0].id);
    Object.assign(runs[0], {resultJson:{executionCancellation:{state:"requested"}}});
    expect((await action())[0]).not.toHaveProperty("activeRunId");
    current.agentId=randomUUID();
    expect(await action()).toEqual([]);
  });
});
