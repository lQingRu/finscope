import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccountActivityHistory } from '../../features/cash-activity/components/account-activity-history';
import type { LabeledAccount } from '../../features/financial-accounts/account-labels';
import { Button, buttonVariants } from '../../shared/ui/button';
import { FormField } from '../../shared/ui/form-field';
import { StateMessage } from '../../shared/ui/state-message';

export function Transactions({
  accountId,
  accounts,
  token,
  queryKey,
  refreshAccounts,
}: {
  accountId?: string;
  accounts: LabeledAccount[];
  token: string;
  queryKey: readonly string[];
  refreshAccounts: () => void;
}) {
  const navigate = useNavigate({ from: '/transactions' });
  const headingId = useId();
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const recoveryAccountId = useRef<string>(undefined);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const discardTitle = useId();
  const discardDescription = useId();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingHistoryAction, setPendingHistoryAction] = useState<(() => void)>();
  const soleAccountId = accounts.length === 1 ? accounts[0].id : undefined;
  const defaultAccount =
    accountId === undefined && accounts.length === 1 ? accounts[0] : undefined;
  const defaultAccountId = defaultAccount?.id;
  const account = defaultAccount ?? accounts.find(({ id }) => id === accountId);
  const unavailable = accountId !== undefined && !account;
  const selectedAccountId = account?.id;
  const hasSelectedAccount = selectedAccountId !== undefined;
  const protectCorrection = hasSelectedAccount && (dirty || saving);
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) =>
      protectCorrection &&
      (next.routeId !== '/workspace/transactions' ||
        (next.search.account ?? soleAccountId) !== selectedAccountId),
    enableBeforeUnload: protectCorrection,
    withResolver: true,
  });
  const updateCorrectionStatus = useCallback((hasEdits: boolean, inProgress: boolean) => {
    setDirty(hasEdits);
    setSaving(inProgress);
    if (!hasEdits && !inProgress) setPendingHistoryAction(undefined);
  }, []);

  function requestHistoryAction(action: () => void) {
    if (saving) return;
    if (dirty) {
      setPendingHistoryAction(() => action);
    } else {
      action();
    }
  }

  useLayoutEffect(() => {
    if (!hasSelectedAccount) updateCorrectionStatus(false, false);
  }, [hasSelectedAccount, updateCorrectionStatus]);

  useLayoutEffect(() => {
    if (blocker.status === 'blocked' && (saving || !hasSelectedAccount)) blocker.reset();
  }, [blocker, hasSelectedAccount, saving]);

  const confirmDiscard = hasSelectedAccount && !saving &&
    (blocker.status === 'blocked' || pendingHistoryAction !== undefined);
  useLayoutEffect(() => {
    if (!confirmDiscard) return;
    const dialog = discardDialog.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [confirmDiscard]);

  function keepEditing() {
    discardDialog.current?.close();
    setPendingHistoryAction(undefined);
    blocker.reset?.();
  }

  function discardChanges() {
    discardDialog.current?.close();
    updateCorrectionStatus(false, false);
    if (blocker.status === 'blocked') blocker.proceed();
    else pendingHistoryAction?.();
  }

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
            onCorrectionStatusChange={updateCorrectionStatus}
            onRequestHistoryAction={requestHistoryAction}
            correctionSaving={saving}
            onAccountUnavailable={refreshAccounts}
          />
        )}
      </div>
      {confirmDiscard && (
        <dialog
          ref={discardDialog}
          className='ui-dialog'
          aria-labelledby={discardTitle}
          aria-describedby={discardDescription}
          onCancel={(event) => {
            event.preventDefault();
            keepEditing();
          }}
        >
          <h2 id={discardTitle} className='text-lg font-semibold'>
            Discard unsaved changes?
          </h2>
          <p id={discardDescription} className='mt-2 text-sm text-muted'>
            Your entries will be lost if you leave this form.
          </p>
          <div className='mt-4 flex flex-wrap justify-end gap-2'>
            <Button variant='outline' autoFocus onClick={keepEditing}>Keep editing</Button>
            <Button onClick={discardChanges}>Discard changes</Button>
          </div>
        </dialog>
      )}
    </div>
  );
}
