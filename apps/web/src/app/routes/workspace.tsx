import type {
  FinancialAccountOverview,
  ReportingPeriod,
} from "@finscope/contracts/financial-accounts";
import type { Session } from "@supabase/supabase-js";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useMatch, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { activityHistoryQueryKey } from "../../features/cash-activity/api/history-cache";
import { labelFinancialAccounts } from "../../features/financial-accounts/account-labels";
import { listAccounts } from "../../features/financial-accounts/api/account-api";
import { AccountForm, AccountList } from "../../features/financial-accounts/components/accounts";
import {
  getPortfolioValuation,
  holdingsQueryKey,
} from "../../features/investments/api/etf-trade-api";
import { Overview } from "../../features/overview/overview";
import { useSingaporeToday } from "../../shared/hooks/use-singapore-today";
import { ApiError, isAccessError } from "../../shared/lib/api-error";
import { discardCachedReads } from "../../shared/lib/discard-cached-reads";
import { Button } from "../../shared/ui/button";
import { StateMessage } from "../../shared/ui/state-message";
import { SignedInShell } from "../layouts/signed-in-shell";
import { QuickActions } from "../quick-actions";
import { workspaceQueryKey } from "../workspace-query-key";
import { Investments } from "./investments";
import { Transactions } from "./transactions";

export function Workspace({
  session,
  signingOut,
  onSignOut,
  signOutError,
}: {
  session: Session;
  signingOut: boolean;
  onSignOut: () => void;
  signOutError: string;
}) {
  const [period, setPeriod] = useState<ReportingPeriod>();
  const accountsMatch = useMatch({ from: "/workspace/accounts", shouldThrow: false });
  const transactionsMatch = useMatch({ from: "/workspace/transactions", shouldThrow: false });
  const investmentsMatch = useMatch({ from: "/workspace/investments", shouldThrow: false });
  const navigate = useNavigate();
  const isAccounts = Boolean(accountsMatch);
  const view = isAccounts
    ? "Accounts"
    : transactionsMatch
      ? "Transactions"
      : investmentsMatch
        ? "Investments"
        : "Overview";
  const accountFormOpen = accountsMatch?.search.open === true;
  const [accountNotice, setAccountNotice] = useState("");
  const [activityNotice, setActivityNotice] = useState<{
    id: number;
    message: string;
    holdings?: string;
  }>();
  const previousView = useRef(view);
  const linkedAccountRow = useLocation({ select: ({ hash }) => hash });

  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    setAccountNotice("");
    setActivityNotice(undefined);
    if (accountFormOpen) return;
    // A link to one account lands on that account. Other navigation lands on the page title.
    (
      document.getElementById(linkedAccountRow) ?? document.getElementById("workspace-title")
    )?.focus();
  }, [view, accountFormOpen, linkedAccountRow]);
  const queryKey = [...workspaceQueryKey, session.user.id];
  const queryClient = useQueryClient();
  const overviewQuery = (requestedPeriod?: ReportingPeriod) =>
    queryOptions<FinancialAccountOverview | null>({
      queryKey: [...queryKey, "overview", requestedPeriod],
      queryFn: async ({ signal, queryKey: requestKey }) => {
        try {
          return await listAccounts(session.access_token, requestedPeriod, signal);
        } catch (error) {
          if (isAccessError(error)) {
            discardCachedReads(queryClient, activityHistoryQueryKey(queryKey));
            discardCachedReads(queryClient, holdingsQueryKey(queryKey));
            queryClient.setQueryData(requestKey, (cached) =>
              cached === undefined ? undefined : null,
            );
            // Recheck the accounts shown on every page when a custom period is denied.
            if (requestedPeriod)
              void queryClient.invalidateQueries({
                queryKey: [...queryKey, "overview", undefined],
                exact: true,
              });
          }
          throw error;
        }
      },
      retry: (failureCount, error) => !isAccessError(error) && failureCount < 1,
    });
  // Cash and accounts come from the default period, so changing the period leaves them in place.
  const accounts = useQuery(overviewQuery());
  const reporting = useQuery(overviewQuery(view === "Overview" ? period : undefined));
  const portfolio = useQuery({
    queryKey: [...queryKey, "portfolio"],
    queryFn: ({ signal }) => getPortfolioValuation(session.access_token, signal),
    enabled: view === "Overview",
    retry: (count, error) => !isAccessError(error) && count < 1,
  });
  const { today } = useSingaporeToday();
  const currentMonth = today.slice(0, 7);
  const loadedMonth = useRef(currentMonth);
  const refetchAccounts = accounts.refetch;
  useEffect(() => {
    if (loadedMonth.current === currentMonth) return;
    loadedMonth.current = currentMonth;
    void refetchAccounts();
  }, [currentMonth, refetchAccounts]);

  const shell = {
    title: view,
    profile: session.user.email || "FinScope profile",
    signingOut,
    onSignOut,
    error: signOutError,
  };

  const isOverview = view === "Overview";
  if (accounts.isPending && !isOverview) {
    return (
      <SignedInShell {...shell}>
        <StateMessage kind="loading" className="ui-card p-5">
          Loading your financial accounts…
        </StateMessage>
      </SignedInShell>
    );
  }

  const accountData = accounts.data;
  const accountRefreshFailed = Boolean(
    !isOverview && accountData && accounts.isRefetchError && !isAccessError(accounts.error),
  );
  const accessError = [accounts.error, reporting.error].find(isAccessError);
  // Overview reports failed requests inside its sections. Losing access blocks every page.
  if (
    accessError ||
    (!isOverview && (!accountData || (accounts.isError && !accountRefreshFailed)))
  ) {
    if (accessError instanceof ApiError && accessError.status === 403) {
      return (
        <SignedInShell {...shell}>
          <section className="max-w-lg ui-card p-6">
            <h2 className="text-lg font-semibold">Access restricted</h2>
            <StateMessage kind="error" className="mt-2">
              Sign in with the designated owner’s Google account to open this workspace.
            </StateMessage>
          </section>
        </SignedInShell>
      );
    }
    return (
      <SignedInShell {...shell}>
        <section className="max-w-lg ui-card p-6">
          <h2 className="text-lg font-semibold">Accounts unavailable</h2>
          <StateMessage kind="error" className="mt-2">
            {accessError
              ? "Your session could not be verified. Sign out and sign in again."
              : "FinScope couldn’t load your financial accounts."}
          </StateMessage>
          {!accessError && (
            <Button variant="outline" className="mt-4" onClick={() => void accounts.refetch()}>
              Try again
            </Button>
          )}
        </section>
      </SignedInShell>
    );
  }

  const ownedAccounts = labelFinancialAccounts(accountData?.accounts ?? []);
  const token = session.access_token;

  function openAccountForm() {
    setAccountNotice("");
    void navigate({ to: "/accounts", search: { open: true } });
  }

  function closeAccountForm() {
    void navigate({ to: "/accounts", search: {}, replace: true }).then(() => {
      document.getElementById("open-account-action")?.focus();
    });
  }

  const quickActions = accountData && (
    <QuickActions
      accounts={ownedAccounts}
      token={token}
      queryKey={queryKey}
      onOpenAccount={openAccountForm}
      onRecorded={(message, holdings) =>
        setActivityNotice((previous) => ({ id: (previous?.id ?? 0) + 1, message, holdings }))
      }
    />
  );

  return (
    <SignedInShell
      {...shell}
      quickActions={quickActions}
      contextualActions={
        isAccounts &&
        !accountFormOpen && (
          <Button id="open-account-action" onClick={openAccountForm}>
            Open a financial account
          </Button>
        )
      }
    >
      {accountRefreshFailed && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <StateMessage kind="error">
            FinScope couldn’t refresh your financial accounts.
          </StateMessage>
          <Button
            variant="outline"
            disabled={accounts.isFetching}
            onClick={() => void accounts.refetch()}
          >
            Retry account refresh
          </Button>
        </div>
      )}
      {activityNotice && (
        // A new element for each save lets screen readers announce a repeated message.
        <div key={activityNotice.id} className="mb-4 flex flex-wrap items-center gap-3">
          <StateMessage kind="success">{activityNotice.message}</StateMessage>
          {activityNotice.holdings && (
            <Link
              to="/investments"
              search={{ account: activityNotice.holdings }}
              className="text-sm font-semibold text-accent underline"
            >
              View brokerage holdings
            </Link>
          )}
        </div>
      )}
      {isAccounts ? (
        accountFormOpen ? (
          <div className="mx-auto max-w-xl">
            <AccountForm
              token={token}
              queryKey={queryKey}
              onCancel={closeAccountForm}
              onSaved={(saved) => {
                setAccountNotice(`${saved.name} was opened.`);
                closeAccountForm();
              }}
            />
          </div>
        ) : (
          <div className="grid min-w-0 gap-6">
            {accountNotice && <StateMessage kind="success">{accountNotice}</StateMessage>}
            <AccountList
              accounts={ownedAccounts}
              token={token}
              queryKey={queryKey}
              onOpenAccount={openAccountForm}
            />
          </div>
        )
      ) : transactionsMatch ? (
        <Transactions
          accountId={transactionsMatch.search.account}
          accounts={ownedAccounts}
          token={token}
          queryKey={queryKey}
          refreshAccounts={accounts.refetch}
        />
      ) : investmentsMatch ? (
        <Investments
          accountId={investmentsMatch.search.account}
          accounts={ownedAccounts}
          token={token}
          queryKey={queryKey}
          refreshAccounts={accounts.refetch}
        />
      ) : (
        <Overview
          current={accounts}
          reporting={reporting}
          portfolio={portfolio}
          period={period}
          currentMonth={currentMonth}
          onPeriodChange={setPeriod}
        />
      )}
    </SignedInShell>
  );
}
