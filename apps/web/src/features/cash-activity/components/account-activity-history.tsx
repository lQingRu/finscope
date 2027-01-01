import { transactionCategories, transactionHistoryQuery } from "@finscope/contracts/transactions";
import type { Transaction, TransactionHistoryQuery } from "@finscope/contracts/transactions";
import type { Transfer, TransferHistoryEntry } from "@finscope/contracts/transfers";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { LabeledAccount } from "../../financial-accounts/account-labels";
import { ApiError, isAccessError } from "../../../shared/lib/api-error";
import { discardCachedReads } from "../../../shared/lib/discard-cached-reads";
import { Button } from "../../../shared/ui/button";
import { formatDate, formatSgd } from "../../../shared/utils/financial-format";
import { FormField } from "../../../shared/ui/form-field";
import { ActivityFundingError, deleteActivity, listTransactions, TransactionApiError } from "../api/activity-api";
import { activityHistoryQueryKey } from "../api/history-cache";
import { TransactionForm } from "./transaction-form";
import { TransferForm } from "./transfer-form";
import "./account-activity-history.css";

const emptyFilters = { type: "", category: "", from: "", to: "" };
const historyFilterForm = z.preprocess(
  (input: typeof emptyFilters) => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== "")),
  transactionHistoryQuery,
);
type HistoryEditor = { kind: "transaction" | "transfer"; id: string };

function isUnavailableHistory(error: unknown) {
  return error instanceof TransactionApiError && error.status === 404;
}

export function AccountActivityHistory({
  account, accounts, headingId, headingRef: heading, token, queryKey,
  onCorrectionStatusChange, onRequestHistoryAction, correctionSaving, onAccountUnavailable,
}: {
  account: LabeledAccount;
  accounts: LabeledAccount[];
  headingId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  token: string;
  queryKey: readonly string[];
  onCorrectionStatusChange: (dirty: boolean, saving: boolean) => void;
  onRequestHistoryAction: (action: () => void) => void;
  correctionSaving: boolean;
  onAccountUnavailable: () => void;
}) {
  const [filters, setFilters] = useState<TransactionHistoryQuery>({});
  const [editor, setEditor] = useState<HistoryEditor>();
  const activeEditor = useRef<HistoryEditor | undefined>(undefined);
  const changeEditor = useCallback((next?: HistoryEditor) => {
    activeEditor.current = next;
    setEditor(next);
    onCorrectionStatusChange(false, false);
  }, [onCorrectionStatusChange]);
  const { register, handleSubmit, reset, setValue, watch, formState: { errors } } = useForm({
    defaultValues: emptyFilters,
    resolver: zodResolver(historyFilterForm),
  });
  const [type, from, to] = watch(["type", "from", "to"]);
  const [notice, setNotice] = useState<{ message: string; error?: true }>();
  const [deleting, setDeleting] = useState<Transaction | TransferHistoryEntry>();
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const deleteTitle = useId();
  const deleteDescription = useId();
  const applyButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const historyKey = activityHistoryQueryKey(queryKey);
  const removal = useMutation({
    mutationFn: (entry: Transaction | TransferHistoryEntry) =>
      deleteActivity(token, "direction" in entry ? "transfer" : "transaction", entry.id),
    onSuccess: async (_data, entry) => {
      await queryClient.invalidateQueries({ queryKey });
      deleteDialog.current?.close();
      setNotice({ message: "direction" in entry ? "Transfer deleted." : "Transaction deleted." });
      heading.current?.focus();
    },
    onError: async (error) => {
      const accessDenied = isAccessError(error);
      if (accessDenied) {
        reportWriteDenial("FinScope couldn’t delete this entry because access was denied.");
        discardCachedReads(queryClient, historyKey);
      }
      if (accessDenied || (error instanceof ApiError && error.status === 404)) {
        await queryClient.invalidateQueries({ queryKey });
      }
    },
  });
  const accountHistoryKey = [...historyKey, account.id];
  const history = useQuery<Awaited<ReturnType<typeof listTransactions>> | null>({
    queryKey: [...accountHistoryKey, filters],
    queryFn: async ({ signal, queryKey: requestKey }) => {
      try {
        return await listTransactions(token, account.id, filters, signal);
      } catch (error) {
        const accessDenied = isAccessError(error);
        if (accessDenied || isUnavailableHistory(error)) {
          discardCachedReads(queryClient, accessDenied ? historyKey : accountHistoryKey, requestKey);
        }
        throw error;
      }
    },
    retry: (count, error) => !isAccessError(error) && !isUnavailableHistory(error) && count < 1,
  });
  const accessDenied = isAccessError(history.error);
  const unavailable = isUnavailableHistory(history.error);
  const historyBlocked = accessDenied || unavailable;
  const historyLoading = history.isPending || (history.data === null && history.isFetching);
  useEffect(() => {
    if (unavailable) onAccountUnavailable();
  }, [onAccountUnavailable, unavailable]);

  const editedEntries = editor?.kind === "transfer" ? history.data?.transfers : history.data?.transactions;
  const editorMissing = Boolean(editor && history.isSuccess && history.data && !editedEntries?.some(({ id }) => id === editor.id));
  useEffect(() => {
    if (!editor || !editorMissing) return;
    changeEditor();
    setNotice({ message: `This ${editor.kind} is no longer in this history.`, error: true });
    heading.current?.focus();
  }, [changeEditor, editor, editorMissing, heading]);

  useEffect(() => {
    const dialog = deleteDialog.current;
    if (historyBlocked) {
      if (dialog?.open) {
        dialog.close();
        heading.current?.focus();
      }
      if (deleting) setDeleting(undefined);
      if (activeEditor.current) {
        changeEditor();
        heading.current?.focus();
      }
      return;
    }
    if (deleting && dialog && !dialog.open) dialog.showModal();
  }, [changeEditor, deleting, heading, historyBlocked]);

  function reportWriteDenial(message: string) {
    deleteDialog.current?.close();
    setDeleting(undefined);
    if (activeEditor.current) changeEditor();
    setNotice({ message, error: true });
    heading.current?.focus();
  }

  function reportCorrectionDenial() {
    reportWriteDenial("FinScope couldn’t save your changes because access was denied.");
  }

  function applyFilters(filters: TransactionHistoryQuery) {
    changeEditor();
    setNotice(undefined);
    setFilters(filters);
  }

  const categories = type === "income" || type === "expense"
    ? transactionCategories[type]
    : [...transactionCategories.income, ...transactionCategories.expense];

  const deletingTransfer = deleting && "direction" in deleting ? deleting : undefined;
  const sourceLabel = deletingTransfer && accounts.find(({ id }) => id === deletingTransfer.sourceAccountId)?.label;
  const destinationLabel = deletingTransfer && accounts.find(({ id }) => id === deletingTransfer.destinationAccountId)?.label;

  const visibleHistory = historyBlocked ? undefined : history.data;
  const entries = visibleHistory && [...visibleHistory.transactions, ...(visibleHistory.transfers ?? [])]
    .sort((first, second) => second.date.localeCompare(first.date));

  function finishEditing(editor: HistoryEditor, saved?: Transaction | Transfer) {
    if (activeEditor.current !== editor) return;
    changeEditor();
    if (!saved) {
      document.getElementById(`edit-${editor.kind}-${editor.id}`)?.focus();
      return;
    }
    if ("accountId" in saved) {
      const destination = accounts.find(({ id }) => id === saved.accountId);
      setNotice({ message: destination && destination.id !== account.id
        ? `Transaction moved to ${destination.label}.`
        : "Transaction updated." });
    } else {
      setNotice({ message: "Transfer updated." });
    }
    heading.current?.focus();
  }

  return (
    <section aria-labelledby={headingId} className="min-w-0 rounded-xl border border-line bg-surface p-5">
      <h3 ref={heading} tabIndex={-1} className="text-base font-semibold [overflow-wrap:anywhere]">{account.label}</h3>
      <form className="mt-4 grid gap-3" aria-label="Filter transaction history"
        onSubmit={handleSubmit((nextFilters) => onRequestHistoryAction(() => applyFilters(nextFilters)))} noValidate>
        <div className="grid gap-3 min-[390px]:grid-cols-2 lg:grid-cols-4">
          <FormField label="Filter by type" error={errors.type?.message}>
            {(attributes) => (
              <select {...attributes} {...register("type", {
                onChange: () => setValue("category", ""),
              })}>
                <option value="">All types</option>
                <option value="income">Income</option>
                <option value="expense">Expense</option>
              </select>
            )}
          </FormField>
          <FormField label="Filter by category" error={errors.category?.message}>
            {(attributes) => (
              <select {...attributes} {...register("category")}>
                <option value="">All categories</option>
                {categories.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
            )}
          </FormField>
          <FormField label="History start date" error={errors.from?.message}>
            {(attributes) => (
              <input {...attributes} type="date" min="0001-01-01" max={to || "9999-12-31"} {...register("from")} />
            )}
          </FormField>
          <FormField label="History end date" error={errors.to?.message}>
            {(attributes) => (
              <input {...attributes} type="date" min={from || "0001-01-01"} max="9999-12-31" {...register("to")} />
            )}
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={applyButton} variant="outline" type="submit" disabled={correctionSaving}>Apply filters</Button>
          {Object.keys(filters).length > 0 && (
            <Button variant="outline" disabled={correctionSaving} onClick={() => onRequestHistoryAction(() => {
              reset(emptyFilters);
              applyFilters({});
              applyButton.current?.focus();
            })}>Clear filters</Button>
          )}
        </div>
      </form>
      {historyLoading && <p role="status" className="mt-4 text-sm text-muted">Loading transactions…</p>}
      {history.isError && !historyLoading && (
        <div className="mt-4">
          <p role="alert" className="text-sm text-danger">
            {accessDenied
              ? "Your session no longer has access. Sign out and try again."
              : unavailable
                ? "This financial account is no longer available."
                : "FinScope couldn’t load the transaction history."}
          </p>
          {!historyBlocked
            && <Button variant="outline" className="mt-3" onClick={() => {
              heading.current?.focus();
              void history.refetch();
            }}>Try again</Button>}
        </div>
      )}
      {!historyBlocked && notice && <p role={notice.error ? "alert" : "status"}
        className={`mt-4 text-sm ${notice.error ? "text-danger" : "text-positive"}`}>{notice.message}</p>}
      {entries?.length === 0 && (
        <p className="mt-4 border-t border-line pt-4 text-sm text-muted">
          {Object.keys(filters).length ? "No transactions match these filters." : "No transactions recorded for this account."}
        </p>
      )}
      {entries && entries.length > 0 && (
        <div className="history-table-container mt-5 rounded-lg border border-line">
          <table role="table" aria-labelledby={headingId} className="ui-table history-table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader" className="history-date">Date</th>
                <th scope="col" role="columnheader">Activity</th>
                <th scope="col" role="columnheader" className="history-amount">Amount</th>
                <th scope="col" role="columnheader" className="history-actions">Actions</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {entries.map((entry) => {
                const isTransfer = "direction" in entry;
                const kind = isTransfer ? "transfer" : "transaction";
                const editing = editor?.kind === kind && editor.id === entry.id;
                const credit = isTransfer ? entry.direction === "incoming" : entry.type === "income";
                const description = !isTransfer && entry.description;
                let label: string;
                let typeLabel: string;
                if (isTransfer) {
                  const otherAccountId = credit ? entry.sourceAccountId : entry.destinationAccountId;
                  const otherAccount = accounts.find(({ id }) => id === otherAccountId);
                  label = otherAccount ? `Transfer ${credit ? "from" : "to"} ${otherAccount.label}` : "Cash transfer";
                  typeLabel = credit ? "Incoming transfer" : "Outgoing transfer";
                } else {
                  label = entry.category;
                  typeLabel = credit ? "Income" : "Expense";
                }
                const editLabel = isTransfer ? typeLabel.toLowerCase() : `${entry.category} transaction`;
                const dateLabel = formatDate(entry.date);
                return (
                  <Fragment key={`${kind}-${entry.id}`}>
                    <tr role="row">
                      <td role="cell" className="text-muted"><time dateTime={entry.date}>{dateLabel}</time></td>
                      <td role="cell">
                        <p className="font-semibold">{label}</p>
                        <p className="text-sm text-muted">{typeLabel}</p>
                        {description && <p className="mt-1 whitespace-pre-wrap text-sm">{description}</p>}
                      </td>
                      <td role="cell" className={`history-amount font-semibold tabular-nums ${credit ? "text-positive" : "text-danger"}`}>
                        {credit ? "+" : "−"}{formatSgd(entry.amount)}
                      </td>
                      <td role="cell">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button variant="outline" id={`edit-${kind}-${entry.id}`}
                            aria-label={`Edit ${editLabel} on ${dateLabel}`} aria-expanded={editing}
                            disabled={correctionSaving}
                            onClick={() => {
                              if (editing) return;
                              onRequestHistoryAction(() => {
                                setNotice(undefined);
                                changeEditor({ kind, id: entry.id });
                              });
                            }}
                          >Edit</Button>
                          <Button variant="outline" disabled={editing}
                            aria-label={`Delete ${editLabel} on ${dateLabel}`}
                            onClick={() => {
                              removal.reset();
                              setNotice(undefined);
                              setDeleting(entry);
                            }}
                          >Delete</Button>
                        </div>
                      </td>
                    </tr>
                    {editing && (
                      <tr role="row">
                        <td role="cell" colSpan={4}>
                          {isTransfer
                            ? <TransferForm accounts={accounts} token={token} queryKey={queryKey}
                              transfer={entry} onCancel={() => onRequestHistoryAction(() => finishEditing(editor))}
                              onStatusChange={onCorrectionStatusChange}
                              onAccessDenied={reportCorrectionDenial}
                              onCorrected={(saved) => finishEditing(editor, saved)} />
                            : <TransactionForm accounts={accounts} token={token} queryKey={queryKey}
                              transaction={entry} onCancel={() => onRequestHistoryAction(() => finishEditing(editor))}
                              onStatusChange={onCorrectionStatusChange}
                              onAccessDenied={reportCorrectionDenial}
                              onCorrected={(saved) => finishEditing(editor, saved)} />}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <dialog ref={deleteDialog} aria-labelledby={deleteTitle} aria-describedby={deleting ? deleteDescription : undefined}
        className="ui-dialog"
        onCancel={(event) => { if (removal.isPending) event.preventDefault(); }}
        onClose={() => setDeleting(undefined)}>
        <h3 id={deleteTitle} className="font-semibold">Delete {deletingTransfer ? "transfer" : "transaction"}?</h3>
        {!historyBlocked && deleting && (
          <p id={deleteDescription} className="my-3 break-words text-sm">
            {"direction" in deleting
              ? <>Remove the {formatSgd(deleting.amount)} transfer on {formatDate(deleting.date)} from both histories.
                This credits {sourceLabel ?? "the source account"} and debits {destinationLabel ?? "the destination account"} by that amount.</>
              : <>Remove the {formatSgd(deleting.amount)} {deleting.type === "income" ? "income" : "expense"} on {formatDate(deleting.date)} from {account.label} and recalculate its balance and cashflow.</>}
          </p>
        )}
        {removal.isError && <p role="alert" className="mb-3 text-sm text-danger">
          {removal.error instanceof ActivityFundingError && removal.error.fundingError
            ? removal.error.fundingError
            : removal.error instanceof ApiError && removal.error.status === 404
              ? "This entry is no longer available."
              : "FinScope couldn’t confirm the deletion. Check the account history before trying again."}
        </p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" autoFocus disabled={removal.isPending} onClick={() => deleteDialog.current?.close()}>Cancel</Button>
          <Button disabled={historyBlocked || removal.isPending || !deleting ||
            (removal.error instanceof ApiError && removal.error.status === 404)}
            onClick={() => { if (deleting) removal.mutate(deleting); }}>
            {removal.isPending ? "Deleting…" : deletingTransfer ? "Delete transfer" : "Delete transaction"}
          </Button>
        </div>
      </dialog>
    </section>
  );
}
