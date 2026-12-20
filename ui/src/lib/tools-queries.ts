import { queryOptions } from "@tanstack/react-query";
import { routinesApi } from "@/api/routines";
import { toolsApi } from "@/api/tools";
import { queryKeys } from "@/lib/queryKeys";

export const TOOL_PROFILES_STALE_TIME_MS = 30_000;
export const TOOL_APPLICATIONS_STALE_TIME_MS = 60_000;
export const TOOL_CONNECTIONS_STALE_TIME_MS = 30_000;
export const TOOL_CATALOG_STALE_TIME_MS = 60_000;
export const COMPANY_ROUTINES_STALE_TIME_MS = 30_000;

export function toolProfilesQuery(companyId: string) {
  return queryOptions({
    queryKey: queryKeys.tools.profiles(companyId),
    queryFn: () => toolsApi.listProfiles(companyId),
    staleTime: TOOL_PROFILES_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function toolProfileSummariesQuery(companyId: string) {
  return queryOptions({
    queryKey: [...queryKeys.tools.profiles(companyId), "summary"] as const,
    queryFn: () => toolsApi.listProfileSummaries(companyId),
    staleTime: TOOL_PROFILES_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function toolApplicationsQuery(companyId: string) {
  return queryOptions({
    queryKey: queryKeys.tools.applications(companyId),
    queryFn: () => toolsApi.listApplications(companyId),
    staleTime: TOOL_APPLICATIONS_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function toolConnectionsQuery(companyId: string) {
  return queryOptions({
    queryKey: queryKeys.tools.connections(companyId),
    queryFn: () => toolsApi.listConnections(companyId),
    staleTime: TOOL_CONNECTIONS_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function toolCatalogQuery(connectionId: string) {
  return queryOptions({
    queryKey: queryKeys.tools.catalog(connectionId),
    queryFn: () => toolsApi.listCatalog(connectionId),
    staleTime: TOOL_CATALOG_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function companyRoutinesQuery(companyId: string) {
  return queryOptions({
    queryKey: queryKeys.routines.list(companyId),
    queryFn: () => routinesApi.list(companyId),
    staleTime: COMPANY_ROUTINES_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}
