import type { QueryClient, QueryKey } from "@tanstack/react-query";

export function activityHistoryQueryKey(workspaceKey: QueryKey) {
  return [...workspaceKey, "transactions"];
}

export function discardHistoryCache(client: QueryClient, queryKey: QueryKey, rejectedRequest?: QueryKey) {
  client.removeQueries({ queryKey, type: "inactive" });

  const activeQueries = { queryKey, type: "active" } as const;
  // Cancellation can restore cached data, so replace it before aborting earlier reads.
  client.setQueriesData(activeQueries, (cached) => cached === undefined ? undefined : null);
  void client.cancelQueries({
    ...activeQueries,
    predicate: (query) => query.queryKey !== rejectedRequest,
  });
}
