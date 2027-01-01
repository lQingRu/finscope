import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { LabeledAccount } from "../../features/financial-accounts/account-labels";
import { FormField } from "../../shared/ui/form-field";
import { StateMessage } from "../../shared/ui/state-message";

/** Resolves the `account` search parameter against the accounts a destination can show. */
export function useAccountSelection<T extends LabeledAccount>(
  to: "/transactions" | "/investments",
  accountId: string | undefined,
  accounts: T[],
) {
  const navigate = useNavigate();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const recoveryAccountId = useRef<string>(undefined);
  const soleAccountId = accounts.length === 1 ? accounts[0].id : undefined;
  const account = accounts.find(({ id }) => id === (accountId ?? soleAccountId));
  const unavailable = accountId !== undefined && !account;
  const defaultAccountId = accountId === undefined ? soleAccountId : undefined;
  const selectedAccountId = account?.id;

  useEffect(() => {
    if (defaultAccountId) {
      void navigate({ to, search: { account: defaultAccountId }, replace: true });
    }
  }, [defaultAccountId, navigate, to]);

  useEffect(() => {
    if (selectedAccountId && recoveryAccountId.current === selectedAccountId) {
      recoveryAccountId.current = undefined;
      headingRef.current?.focus();
    }
  }, [selectedAccountId]);

  function select(nextAccountId: string) {
    // The selector disappears once the sole account is chosen, so its focus moves to the results.
    if (unavailable && accounts.length === 1) recoveryAccountId.current = nextAccountId;
    void navigate({ to, search: { account: nextAccountId } });
  }

  return { accounts, account, unavailable, soleAccountId, headingRef, select };
}

export function AccountSelector({
  selection: { accounts, account, unavailable, select },
  label,
  unavailableMessage,
  empty,
}: {
  selection: ReturnType<typeof useAccountSelection>;
  label: string;
  unavailableMessage: string;
  empty: ReactNode;
}) {
  if (accounts.length === 1 && !unavailable) return null;
  return (
    <div className="ui-card min-w-0 p-5">
      {unavailable && (
        <StateMessage kind="error" className="mb-3">
          {unavailableMessage}
        </StateMessage>
      )}
      {accounts.length === 0 ? (
        empty
      ) : (
        <FormField label={label}>
          {(attributes) => (
            <select
              {...attributes}
              value={account?.id ?? ""}
              onChange={(event) => select(event.currentTarget.value)}
            >
              <option value="" disabled>
                Select a {label.toLowerCase()}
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
  );
}
