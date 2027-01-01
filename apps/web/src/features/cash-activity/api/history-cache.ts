import type { QueryKey } from "@tanstack/react-query";

export function activityHistoryQueryKey(workspaceKey: QueryKey) {
  return [...workspaceKey, "transactions"];
}
