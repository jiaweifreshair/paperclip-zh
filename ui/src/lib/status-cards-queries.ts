import { queryOptions } from "@tanstack/react-query";
import { statusCardsApi } from "@/api/statusCards";
import { queryKeys } from "@/lib/queryKeys";

export const STATUS_CARD_DETAIL_STALE_TIME_MS = 30_000;

export function statusCardUpdatesQuery(cardId: string) {
  return queryOptions({
    queryKey: queryKeys.statusCards.updates(cardId),
    queryFn: () => statusCardsApi.updates(cardId),
    staleTime: STATUS_CARD_DETAIL_STALE_TIME_MS,
  });
}

export function statusCardSummaryRevisionsQuery(cardId: string) {
  return queryOptions({
    queryKey: queryKeys.statusCards.summaryRevisions(cardId),
    queryFn: () => statusCardsApi.summaryRevisions(cardId),
    staleTime: STATUS_CARD_DETAIL_STALE_TIME_MS,
  });
}

export function statusCardDryRunQuery(cardId: string) {
  return queryOptions({
    queryKey: queryKeys.statusCards.dryRun(cardId),
    queryFn: () => statusCardsApi.dryRun(cardId),
    staleTime: STATUS_CARD_DETAIL_STALE_TIME_MS,
  });
}
