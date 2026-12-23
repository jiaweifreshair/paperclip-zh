import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { agentsApi } from "../api/agents";
import { api, ApiError } from "../api/client";
import { healthApi } from "../api/health";
import { heartbeatsApi } from "../api/heartbeats";
import { usePageVisibility } from "../lib/page-visibility";
import { queryKeys } from "../lib/queryKeys";
import { recordsFor, seatsFor, type Registry, type WorkSnapshot } from "../lib/zhimai-work";
import { useCompany } from "./CompanyContext";
import { useCompanyLiveEvent, useHasCompanyLiveConnection } from "./LiveUpdatesProvider";

import { SeatContext, WorkContext, type Board } from "./ZhimaiSeats";

// A sleeping local service may wake later than the tab. Retry transient
// failures, but leave authorization and unconfigured routes alone.
function recoveryInterval(error: Error | null) {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) return false;
  return 15_000;
}

export function ZhimaiSeatsProvider({ children }: { children: ReactNode }) {
  const { selectedCompany } = useCompany();
  const health = useQuery({ queryKey: queryKeys.health, queryFn: healthApi.get });
  const local = !!selectedCompany && health.data?.deploymentMode === "local_trusted";
  const id = selectedCompany?.id ?? "";
  const { pathname } = useLocation();
  const details = /\/(dashboard|business-flows|org|agents\/[^/]+)\/?$/.test(pathname);
  const client = useQueryClient();
  const { visible } = usePageVisibility();
  const connected = useHasCompanyLiveConnection(id);
  const base = "/companies/" + id + "/business-flows";
  const registry = useQuery({
    queryKey: ["business-flows", id],
    queryFn: ({ signal }) => api.get<Registry>(base, { signal }),
    enabled: local && visible, staleTime: 30_000, retry: false,
    refetchInterval: query => query.state.status === "error" ? recoveryInterval(query.state.error) : false,
  });
  const configured = local && registry.data?.companyId === id && !!registry.data.plans.length && !registry.isError;
  const agents = useQuery({
    queryKey: queryKeys.agents.list(id), queryFn: () => agentsApi.list(id), enabled: configured && visible,
  });
  // Use the same company-scoped snapshot the sidebar maintains from socket events.
  const runs = useQuery({
    queryKey: queryKeys.liveRuns(id), queryFn: () => heartbeatsApi.liveRunsForCompany(id),
    enabled: configured && visible, refetchOnMount: "always",
  });
  const enabled = configured && visible && details;
  const activity = useQuery({
    queryKey: ["zhimai-activity", id], enabled,
    queryFn: ({ signal }) => api.get<WorkSnapshot>(base + "/activity", { signal, cache: "no-store", timeoutMs: 9000 }),
    retry: false, staleTime: 0, gcTime: 0,
    refetchInterval: query => !enabled ? false : query.state.status === "error" ? recoveryInterval(query.state.error) :
      query.state.data?.items.some(row => row.state === "processing") ? 450 : 1500,
  });
  // Some receipts are persisted just after the heartbeat completes. Coalesce a
  // burst of events into a trailing read, scoped to this company's visible tab.
  const refreshTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (enabled && connected) void client.invalidateQueries({ queryKey: ["zhimai-activity", id] }, { cancelRefetch: false });
    return () => {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = undefined;
    };
  }, [enabled, connected, id, client]);
  useCompanyLiveEvent(event => {
    if (!local || event.companyId !== id || !visible) return;
    if (event.type === "agent.status" || (event.type === "activity.logged" && String(event.payload?.action).startsWith("workflow."))) {
      void client.invalidateQueries({ queryKey: ["business-flows", id] });
    }
    if (!enabled || !["heartbeat.run.status", "agent.status", "activity.logged"].includes(event.type)) return;
    if (refreshTimer.current !== undefined) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = undefined;
      void client.invalidateQueries({ queryKey: ["zhimai-activity", id] }, { cancelRefetch: false });
    }, 120);
  });

  const snapshot = enabled && activity.isSuccess && activity.data?.companyId === id && activity.isFetchedAfterMount && !activity.isPaused ? activity.data : undefined;
  const records = useMemo(() => snapshot && registry.data
    ? recordsFor(registry.data.plans, snapshot.items) : [], [registry.data, snapshot?.items]);
  const seats = useMemo(() => configured && registry.data && agents.isSuccess
    ? seatsFor(id, registry.data.plans, agents.data, runs.isSuccess ? runs.data : [], connected && visible)
    : [], [configured, registry.data, agents.data, agents.isSuccess, runs.data, runs.isSuccess, id, connected, visible]);
  const byId = useMemo(() => {
    const map = new Map(seats.map(s => [s.agentId, s]));
    for (const { current, item } of records) {
      const seat = current && map.get(current.agentId);
      if (!seat) continue;
      if (connected && item.activeRunId && ["active", "idle", "running"].includes(seat.agent.status))
        map.set(seat.agentId, { ...seat, working: true });
      else if (!seat.working && ["need", "review"].includes(item.state))
        map.set(seat.agentId, { ...seat, waiting: true });
    }
    return map;
  }, [connected, records, seats]);
  const [refreshing, setRefreshing] = useState(false);
  const board: Board | null = !configured ? null : {
    id, seats, records, connected: connected && visible, asOf: snapshot?.asOf,
    refreshing, pending: activity.isPending && !activity.isPaused, unavailable: activity.isPaused || activity.isError || agents.isError || (activity.isSuccess && !snapshot),
    refresh() {
      if (!enabled || refreshing) return;
      // Only spin for a user request, never for the frequent background reads.
      setRefreshing(true);
      const keys = [["business-flows", id], ["zhimai-activity", id], queryKeys.liveRuns(id), queryKeys.agents.list(id)];
      void Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey })))
        .finally(() => setRefreshing(false));
    },
  };
  return <SeatContext.Provider value={byId}><WorkContext.Provider value={board}>{children}</WorkContext.Provider></SeatContext.Provider>;
}
