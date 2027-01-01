import type { AccountWithBalance } from "@finscope/contracts/financial-accounts";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { LabeledAccount } from "../../features/financial-accounts/account-labels";
import { BrokerageHoldings } from "../../features/investments/components/brokerage-holdings";
import { buttonVariants } from "../../shared/ui/button";
import { StateMessage } from "../../shared/ui/state-message";
import { AccountSelector, useAccountSelection } from "./account-selection";

export function Investments({
  accountId,
  accounts,
  token,
  queryKey,
  refreshAccounts,
}: {
  accountId?: string;
  accounts: LabeledAccount<AccountWithBalance>[];
  token: string;
  queryKey: readonly string[];
  refreshAccounts: () => void;
}) {
  const headingId = useId();
  const brokerages = accounts.filter(({ type }) => type === "brokerage");
  const selection = useAccountSelection("/investments", accountId, brokerages);
  const account = brokerages.find(({ id }) => id === selection.account?.id);

  return (
    <div className="min-w-0">
      <h2 id={headingId} className="mb-3 text-lg font-semibold">
        Brokerage holdings
      </h2>
      <div className="grid min-w-0 gap-4">
        <AccountSelector
          selection={selection}
          label="Brokerage account"
          unavailableMessage="This isn’t one of your available brokerage accounts."
          empty={
            <>
              <StateMessage kind="empty">
                No brokerage accounts yet. Open a brokerage account to see its holdings and ETF trades.
              </StateMessage>
              <Link
                to="/accounts"
                search={{ open: true }}
                className={buttonVariants({ className: "mt-3" })}
              >
                Open a brokerage account
              </Link>
            </>
          }
        />
        {account && (
          <BrokerageHoldings
            key={account.id}
            account={account}
            headingId={headingId}
            headingRef={selection.headingRef}
            token={token}
            queryKey={queryKey}
            onAccountUnavailable={refreshAccounts}
          />
        )}
      </div>
    </div>
  );
}
