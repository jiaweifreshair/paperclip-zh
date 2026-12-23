import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { authUsers, boardApiKeys, companyMemberships } from "@paperclipai/db";
import { WebSocket } from "ws";
import { describe, expect, it, vi } from "vitest";
import { setupLiveEventsWebSocketServer } from "../realtime/live-events-ws.js";
import { createBoardApiToken, hashBearerToken } from "../services/board-auth.js";
import { createPluginEventBus } from "../services/plugin-event-bus.js";
import { buildHostServices } from "../services/plugin-host-services.js";

vi.mock("../realtime/task-toast-eligibility.js", () => ({
  taskToastEligible: vi.fn(async () => false),
}));

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";

type KeyRecord = {
  id: string;
  userId: string;
  companyId: string | null;
  lockedProfile: string | null;
  scopes: null;
  name: string;
  keyHash: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
};

function createBoardAuthDb(state: {
  keys: KeyRecord[];
  users: Array<{ id: string; name: string; email: string }>;
  memberships: Array<{ id: string; companyId: string; principalId: string; membershipRole: string; status: string }>;
}) {
  const dialect = new PgDialect();
  function extractStrings(node: unknown): string[] {
    if (!node) return [];
    const { params } = dialect.sqlToQuery(node as SQL);
    return params.filter((p): p is string => typeof p === "string");
  }

  return {
    select: () => {
      let table = "";
      let whereValues: string[] = [];
      const resolveRows = () => {
        if (table === getTableName(boardApiKeys)) {
          return state.keys.filter(
            (k) =>
              k.revokedAt === null &&
              (whereValues.length === 0 ||
                whereValues.includes(k.keyHash) ||
                whereValues.includes(k.id)),
          );
        }
        if (table === getTableName(authUsers)) {
          return state.users.filter((u) => whereValues.includes(u.id));
        }
        if (table === getTableName(companyMemberships)) {
          return state.memberships.filter(
            (m) =>
              m.status === "active" &&
              whereValues.includes(m.principalId) &&
              (whereValues.every((v) => v !== COMPANY_A && v !== COMPANY_B) ||
                whereValues.includes(m.companyId)),
          );
        }
        return [];
      };
      const query = {
        from: (t: Parameters<typeof getTableName>[0]) => {
          table = getTableName(t);
          return query;
        },
        where: (cond: unknown) => {
          whereValues = extractStrings(cond);
          return query;
        },
        limit: async (n: number) => resolveRows().slice(0, n),
        then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(resolveRows()).then(resolve),
      };
      return query;
    },
    update: () => ({
      set: () => ({
        where: () => Promise.resolve([]),
      }),
    }),
  };
}

describe("Real TCP WebSocket E2E: BoardApiKey auth + @zhimai/plugin-org plugin.ui.updated push + revocation", () => {
  it("authenticates BoardApiKey over real TCP WS, streams plugin.ui.updated, isolates tenants, and cuts off revoked keys", async () => {
    const tokenA = createBoardApiToken();
    const tokenB = createBoardApiToken();
    const keyA: KeyRecord = {
      id: randomUUID(),
      userId: "user-a",
      companyId: COMPANY_A,
      lockedProfile: null,
      scopes: null,
      name: "Desktop Key A",
      keyHash: hashBearerToken(tokenA),
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60 * 60_000),
    };
    const keyB: KeyRecord = {
      id: randomUUID(),
      userId: "user-b",
      companyId: COMPANY_B,
      lockedProfile: null,
      scopes: null,
      name: "Desktop Key B",
      keyHash: hashBearerToken(tokenB),
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60 * 60_000),
    };
    const db = createBoardAuthDb({
      keys: [keyA, keyB],
      users: [
        { id: "user-a", name: "Alice", email: "alice@a.test" },
        { id: "user-b", name: "Bob", email: "bob@b.test" },
      ],
      memberships: [
        { id: "m-a", companyId: COMPANY_A, principalId: "user-a", membershipRole: "owner", status: "active" },
        { id: "m-b", companyId: COMPANY_B, principalId: "user-b", membershipRole: "owner", status: "active" },
      ],
    });

    const server = createServer();
    const wss = setupLiveEventsWebSocketServer(server, db as never, {
      deploymentMode: "authenticated",
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;

    const bus = createPluginEventBus();
    const host = buildHostServices({} as never, "plugin-zhimai-db-id", "zhimai.plugin-org", bus);
    let socketA: WebSocket | null = null;

    try {
      // 1. Cross-company upgrade MUST be rejected with HTTP 403!
      const badUpgrade = new WebSocket(`ws://127.0.0.1:${port}/api/companies/${COMPANY_A}/events/ws`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      badUpgrade.on("error", () => {});
      const [, errResp] = (await once(badUpgrade, "unexpected-response")) as [unknown, { statusCode?: number }];
      expect(errResp.statusCode).toBe(403);
      badUpgrade.close();

      // 2. Authorized Company A BoardApiKey upgrades cleanly (HTTP 101)!
      socketA = new WebSocket(`ws://127.0.0.1:${port}/api/companies/${COMPANY_A}/events/ws`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const received: Array<{ type: string; companyId: string; payload: Record<string, unknown> }> = [];
      socketA.on("message", (raw) => {
        received.push(JSON.parse(raw.toString("utf8")));
      });
      await once(socketA, "open");

      // 3. Emit Company B event (must NOT cross-deliver) + Company A plugin event (must deliver content-free!).
      await host.events.emit({
        name: "flow.started",
        companyId: COMPANY_B,
        payload: { entityType: "flow_case", entityId: "foreign-case" },
      });
      await host.events.emit({
        name: "flow.agent_woken",
        companyId: COMPANY_A,
        payload: {
          entityType: "flow_case",
          entityId: "case-a-1",
          occurredAt: "2026-12-23T10:30:00.000Z",
          secretLeak: "NEVER_SEND_OVER_WS",
        },
      });

      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received[0]).toMatchObject({
        companyId: COMPANY_A,
        type: "plugin.ui.updated",
        payload: {
          pluginKey: "zhimai.plugin-org",
          eventName: "flow.agent_woken",
          entityType: "flow_case",
          entityId: "case-a-1",
        },
      });
      expect(JSON.stringify(received[0])).not.toContain("NEVER_SEND_OVER_WS");

      // 4. Revoke BoardApiKey mid-session -> open socket stops receiving events AND new upgrades get 403!
      keyA.revokedAt = new Date();
      await host.events.emit({
        name: "flow.delivered",
        companyId: COMPANY_A,
        payload: { entityType: "flow_case", entityId: "case-a-1" },
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(received).toHaveLength(1);

      const revokedUpgrade = new WebSocket(`ws://127.0.0.1:${port}/api/companies/${COMPANY_A}/events/ws`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      revokedUpgrade.on("error", () => {});
      const [, revokedResp] = (await once(revokedUpgrade, "unexpected-response")) as [unknown, { statusCode?: number }];
      expect(revokedResp.statusCode).toBe(403);
      revokedUpgrade.close();
    } finally {
      host.dispose();
      socketA?.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
