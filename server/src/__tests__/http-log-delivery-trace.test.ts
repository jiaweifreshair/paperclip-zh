import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import request from "supertest";
import { expect, it } from "vitest";
import { createHttpLogger } from "../middleware/logger.js";

const path = "/api/plugins/zhimai.plugin-org/actions/flow-deliver";
const id = "1b73b96c-bf50-4fbc-991b-aaabbccddeef";
it.each([200, 409, 500])("correlates delivery ingress and %i response without exposing notes", async status => {
  const out: string[] = [];
  const write = new Writable({ write(chunk, _, next) { out.push(chunk.toString()); next(); } });
  const app = express();
  app.use(createHttpLogger(pino(write)));
  app.use(express.json());
  app.post(path, (_, res) => {
    expect(out.join("")).toContain("cloud_received");
    res.setHeader("X-Upstream", "response-canary");
    res.status(status).json({ ok: status === 200 });
  });
  await request(app).post(path + "?q=query-canary")
    .set("X-Zhimai-Delivery-Trace", id).set("X-Test", "header-canary")
    .send({ params: { proof: "private-note-canary" } }).expect(status);
  const rows = out.join("").trim().split("\n").map(s => JSON.parse(s));
  expect(rows.filter(r => r.stage === "cloud_received" && r.traceId === id)).toHaveLength(1);
  expect(rows.some(r => r.traceId === id && r.res?.statusCode === status)).toBe(true);
  expect(out.join("")).not.toContain("canary");
});

it("ignores malformed delivery trace IDs and keeps unrelated routes separate", async () => {
  const out: string[] = [];
  const stream = new Writable({ write(chunk, _, next) { out.push(chunk.toString()); next(); } });
  const app = express();
  app.use(createHttpLogger(pino(stream)));
  app.use((_, res) => res.sendStatus(200));
  await request(app).post(path).set("X-Zhimai-Delivery-Trace", "not-a-uuid");
  await request(app).post("/api/health").set("X-Zhimai-Delivery-Trace", id);
  expect(out.join("")).not.toContain("not-a-uuid");
  expect(out.join("")).not.toContain("cloud_received");
});
