import type { ReportingPeriod } from "@finscope/contracts/financial-accounts";
import type { Session } from "@supabase/supabase-js";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useMatch, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { activityHistoryQueryKey, discardHistoryCache } from "../../features/cash-activity/api/history-cache";
import { labelFinancialAccounts } from "../../features/financial-accounts/account-labels";
import { listAccounts } from "../../features/financial-accounts/api/account-api";
import { AccountForm, AccountList } from "../../features/financial-accounts/components/accounts";
import { getPortfolioValuation } from "../../features/investments/api/etf-trade-api";
import { BrokerageHoldings } from "../../features/investments/components/brokerage-holdings";
import { Overview } from "../../features/overview/overview";
import { ApiError, isAccessError } from "../../shared/lib/api-error";
import { Button } from "../../shared/ui/button";
import { StateMessage } from "../../shared/ui/state-message";
import { SignedInShell } from "../layouts/signed-in-shell";
import { QuickActions } from "../quick-actions";
import { workspaceQueryKey } from "../workspace-query-key";
import { Transactions } from "./transactions";

export function Workspace({ session, signingOut, onSignOut, signOutError }: {
  session: Session;
  signingOut: boolean;
  onSignOut: () => void;
  signOutError: string;
}) {
  const [period, setPeriod] = useState<ReportingPeriod>();
  const accountsMatch = useMatch({ from: "/workspace/accounts", shouldThrow: false });
  const transactionsMatch = useMatch({ from: "/workspace/transactions", shouldThrow: false });
  const navigate = useNavigate();
  const isAccounts = Boolean(accountsMatch);
  const view = isAccounts ? "Accounts" : transactionsMatch ? "Transactions" : "Overview";
  const accountFormOpen = accountsMatch?.search.open === true;
  const holdingsId = accountsMatch?.search.holdings;
  const [accountNotice, setAccountNotice] = useState("");
  const [activityNotice, setActivityNotice] = useState<{ message: string; holdings?: string }>();
  const previousView = useRef(view);

  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    setAccountNotice("");
    if (!accountFormOpen) document.getElementById("workspace-title")?.focus();
  }, [view, accountFormOpen]);
  const queryKey = [...workspaceQueryKey, session.user.id];
  const queryClient = useQueryClient();
  const reportingPeriod = view === "Overview" ? period : undefined;
  const accounts = useQuery<Awaited<ReturnType<typeof listAccounts>> | null>({
    queryKey: [...queryKey, "overview", reportingPeriod],
    queryFn: async ({ signal, queryKey: requestKey }) => {
      try {
        return await listAccounts(session.access_token, reportingPeriod, signal);
      } catch (error) {
        if (isAccessError(error)) {
          discardHistoryCache(queryClient, activityHistoryQueryKey(queryKey));
          queryClient.setQueryData(requestKey, (cached) => cached === undefined ? undefined : null);
        }
        throw error;
      }
    },
    placeholderData: keepPreviousData,
    retry: (failureCount, error) => !isAccessError(error) && failureCount < 1,
  });
  const portfolio = useQuery({
    queryKey: [...queryKey, "portfolio"],
    queryFn: ({ signal }) => getPortfolioValuation(session.access_token, signal),
    enabled: view === "Overview" && accounts.isSuccess,
    retry: (count, error) => !isAccessError(error) && count < 1,
  });
  const shell = {
    title: view,
    profile: session.user.email || "FinScope profile",
    signingOut,
    onSignOut,
    error: signOutError,
  };

  if (accounts.isPending || (transactionsMatch && accounts.isPlaceholderData)) {
    return (
      <SignedInShell {...shell}>
        <StateMessage kind="loading" className="ui-card p-5">Loading your financial accounts…</StateMessage>
      </SignedInShell>
    );
  }

  const accountData = accounts.data;
  const accountRefreshFailed = Boolean(
    transactionsMatch && accountData && accounts.isRefetchError && !isAccessError(accounts.error),
  );
  if (!accountData || (accounts.isError && !accountRefreshFailed)) {
    if (accounts.error instanceof ApiError && accounts.error.status === 403) {
      return (
        <SignedInShell {...shell}>
          <section className="max-w-lg ui-card p-6">
            <h2 className="text-lg font-semibold">Access restricted</h2>
            <StateMessage kind="error" className="mt-2">Sign in with the designated owner’s Google account to open this workspace.</StateMessage>
          </section>
        </SignedInShell>
      );
    }
    return (
      <SignedInShell {...shell}>
        <section className="max-w-lg ui-card p-6">
          <h2 className="text-lg font-semibold">Accounts unavailable</h2>
          <StateMessage kind="error" className="mt-2">
            {isAccessError(accounts.error)
              ? "Your session could not be verified. Sign out and sign in again."
              : "FinScope couldn’t load your financial accounts."}
          </StateMessage>
          {!isAccessError(accounts.error) && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void accounts.refetch()}>Try again</Button>
              {reportingPeriod && <Button variant="outline" onClick={() => setPeriod(undefined)}>Use this month</Button>}
            </div>
          )}
        </section>
      </SignedInShell>
    );
  }

  const ownedAccounts = labelFinancialAccounts(accountData.accounts);
  const selectedBrokerage = ownedAccounts.find(({ id, type }) => id === holdingsId && type === "brokerage");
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

  function showHoldings(id?: string) {
    void navigate({ to: "/accounts", search: { holdings: id } });
  }

  const quickActions = (
    <QuickActions accounts={ownedAccounts} token={token} queryKey={queryKey}
      onOpenAccount={openAccountForm} onRecorded={(message, holdings) => setActivityNotice({ message, holdings })} />
  );

  return (
    <SignedInShell {...shell} quickActions={quickActions} contextualActions={isAccounts && !accountFormOpen && (
      <Button id="open-account-action" onClick={openAccountForm}>Open a financial account</Button>
    )}>
      {accountRefreshFailed && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <StateMessage kind="error">FinScope couldn’t refresh your financial accounts.</StateMessage>
          <Button variant="outline" disabled={accounts.isFetching} onClick={() => void accounts.refetch()}>
            Retry account refresh
          </Button>
        </div>
      )}
      {activityNotice && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <StateMessage kind="success">{activityNotice.message}</StateMessage>
          {activityNotice.holdings && (
            <Link to="/accounts" search={{ holdings: activityNotice.holdings }} className="text-sm font-semibold text-accent underline">
              View brokerage holdings
            </Link>
          )}
        </div>
      )}
      {isAccounts ? (
        accountFormOpen ? (
          <div className="mx-auto max-w-xl">
            <AccountForm token={token} queryKey={queryKey} onCancel={closeAccountForm} onSaved={(saved) => {
              setAccountNotice(`${saved.name} was opened.`);
              closeAccountForm();
            }} />
          </div>
        ) : (
          <div className="grid min-w-0 gap-6">
            {accountNotice && <StateMessage kind="success">{accountNotice}</StateMessage>}
            <AccountList accounts={ownedAccounts} token={token} queryKey={queryKey} onOpenAccount={openAccountForm}
              holdingsId={holdingsId} onHoldings={(id) => {
                if (id === holdingsId) document.getElementById("brokerage-holdings-heading")?.focus();
                else showHoldings(id);
              }} />
            {selectedBrokerage && (
              <BrokerageHoldings key={`holdings-${selectedBrokerage.id}`} account={selectedBrokerage} token={token} queryKey={queryKey}
                onClose={() => {
                  showHoldings();
                  document.getElementById(`holdings-${selectedBrokerage.id}`)?.focus();
                }} />
            )}
          </div>
        )
      ) : transactionsMatch ? (
        <Transactions accountId={transactionsMatch.search.account} accounts={ownedAccounts} token={token}
          queryKey={queryKey} refreshAccounts={accounts.refetch} />
      ) : (
        <Overview
          summary={accountData.summary}
          accounts={ownedAccounts}
          period={period}
          isReportingPeriodLoading={accounts.isPlaceholderData}
          onPeriodChange={setPeriod}
          portfolio={portfolio}
          manageAccountsLink={
            <Link to="/accounts" className="text-sm font-semibold text-accent underline">Manage accounts</Link>
          }
        />
      )}
    </SignedInShell>
  );
}
