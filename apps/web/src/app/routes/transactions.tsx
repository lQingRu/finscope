import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef } from 'react';
import { AccountActivityHistory } from '../../features/cash-activity/components/account-activity-history';
import type { LabeledAccount } from '../../features/financial-accounts/account-labels';
import { buttonVariants } from '../../shared/ui/button';
import { FormField } from '../../shared/ui/form-field';
import { StateMessage } from '../../shared/ui/state-message';

export function Transactions({
  accountId,
  accounts,
  token,
  queryKey,
}: {
  accountId?: string;
  accounts: LabeledAccount[];
  token: string;
  queryKey: readonly string[];
}) {
  const navigate = useNavigate({ from: '/transactions' });
  const headingId = useId();
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const recoveryAccountId = useRef<string>(undefined);
  const defaultAccount =
    accountId === undefined && accounts.length === 1 ? accounts[0] : undefined;
  const defaultAccountId = defaultAccount?.id;
  const account = defaultAccount ?? accounts.find(({ id }) => id === accountId);
  const unavailable = accountId !== undefined && !account;
  const selectedAccountId = account?.id;

  useEffect(() => {
    if (defaultAccountId) {
      void navigate({ search: { account: defaultAccountId }, replace: true });
    }
  }, [defaultAccountId, navigate]);

  useEffect(() => {
    if (selectedAccountId && recoveryAccountId.current === selectedAccountId) {
      recoveryAccountId.current = undefined;
      historyHeading.current?.focus();
    }
  }, [selectedAccountId]);

  return (
    <div className='min-w-0'>
      <h2 id={headingId} className='mb-3 text-lg font-semibold'>
        Transaction history
      </h2>
      <div className='grid min-w-0 gap-4'>
        {(accounts.length !== 1 || unavailable) && (
          <div className='ui-card min-w-0 p-5'>
            {unavailable && (
              <StateMessage kind='error' className='mb-3'>
                This financial account is no longer available.
              </StateMessage>
            )}
            {accounts.length === 0 ? (
              <>
                <StateMessage kind='empty'>
                  No financial accounts yet. Open an account to see its
                  transaction history.
                </StateMessage>
                <Link
                  to='/accounts'
                  search={{ open: true }}
                  className={buttonVariants({ className: 'mt-3' })}
                >
                  Open your first financial account
                </Link>
              </>
            ) : (
              <FormField label='Financial account'>
                {(attributes) => (
                  <select
                    {...attributes}
                    value={account?.id ?? ''}
                    onChange={(event) => {
                      const nextAccountId = event.currentTarget.value;
                      if (unavailable && accounts.length === 1) {
                        recoveryAccountId.current = nextAccountId;
                      }
                      void navigate({ search: { account: nextAccountId } });
                    }}
                  >
                    <option value='' disabled>
                      Select a financial account
                    </option>
                    {accounts.map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
            )}
          </div>
        )}
        {account && (
          <AccountActivityHistory
            key={account.id}
            account={account}
            accounts={accounts}
            headingId={headingId}
            headingRef={historyHeading}
            token={token}
            queryKey={queryKey}
          />
        )}
      </div>
    </div>
  );
}
