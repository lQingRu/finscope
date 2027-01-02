import type { EtfHolding, EtfTrade } from "@finscope/contracts/etf-trades";
import type { AccountWithBalance } from "@finscope/contracts/financial-accounts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { isAccessError } from "../../../shared/lib/api-error";
import { discardCachedReads } from "../../../shared/lib/discard-cached-reads";
import type { LabeledAccount } from "../../financial-accounts/account-labels";
import { Button } from "../../../shared/ui/button";
import { StateMessage } from "../../../shared/ui/state-message";
import {
  deleteEtfTrade,
  EtfTradeApiError,
  getBrokerageHoldings,
  holdingsQueryKey,
  isNotFound,
} from "../api/etf-trade-api";
import { EtfTradeForm } from "./etf-trade-form";
import { MarketPriceForm } from "./market-price-form";
import { formatDate, formatSgd, formatPreciseSgd } from "../../../shared/utils/financial-format";

type Notice = { message: string; error?: true };

const unavailableTrade: Notice = { message: "This trade is no longer available.", error: true };
const deniedSave: Notice = {
  message: "FinScope couldn’t save this trade because access was denied.",
  error: true,
};
const deniedPrice: Notice = {
  message: "FinScope couldn’t save this price because access was denied.",
  error: true,
};
const deniedDeletion: Notice = {
  message: "FinScope couldn’t delete this trade because access was denied.",
  error: true,
};

type HoldingProps = {
  account: LabeledAccount;
  token: string;
  queryKey: readonly string[];
};

function securityName({ ticker, exchange }: Pick<EtfHolding, "ticker" | "exchange">) {
  return exchange ? `${ticker} · ${exchange}` : ticker;
}

function Metrics({ entries }: { entries: Array<[string, string]> }) {
  return (
    <dl className="grid min-w-0 gap-3 min-[30rem]:grid-cols-2 md:grid-cols-3">
      {entries.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="mt-1 break-all text-sm font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TradeHistoryEntry({
  account,
  token,
  queryKey,
  trade,
  onEntryClosed,
}: HoldingProps & {
  trade: EtfTrade;
  onEntryClosed: (notice: Notice) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const deleteTitle = useId();
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () => deleteEtfTrade(token, trade.id),
    onSuccess: async () => {
      dialog.current?.close();
      await client.invalidateQueries({ queryKey });
      onEntryClosed({ message: "Trade deleted." });
    },
    onError: async (error) => {
      if (isNotFound(error)) {
        dialog.current?.close();
        onEntryClosed(unavailableTrade);
      }
      if (isAccessError(error)) {
        dialog.current?.close();
        onEntryClosed(deniedDeletion);
        discardCachedReads(client, holdingsQueryKey(queryKey));
      }
      if (isAccessError(error) || isNotFound(error)) await client.invalidateQueries({ queryKey });
    },
  });
  const title = trade.type === "buy" ? "Buy" : "Sell";
  const metrics: Array<[string, string]> = [
    ["Quantity", trade.quantity],
    ["Execution price", formatPreciseSgd(trade.executionPrice)],
    ["Gross amount", formatPreciseSgd(trade.grossAmount)],
    ["Fee", formatSgd(trade.fee)],
    ["Brokerage cash movement", formatPreciseSgd(trade.cashMovement)],
  ];
  if (trade.realisedPnl !== null)
    metrics.push(["Realised P&L", formatPreciseSgd(trade.realisedPnl)]);

  function finishEditing() {
    setEditing(false);
    editButton.current?.focus();
  }

  return (
    <li className="min-w-0 py-4">
      <h5 className="mb-3 font-semibold">
        {title} · <time dateTime={trade.date}>{formatDate(trade.date)}</time>
      </h5>
      <Metrics entries={metrics} />
      {(trade.purpose || trade.strategy || trade.tags.length > 0 || trade.notes) && (
        <dl className="mt-3 grid min-w-0 gap-2 text-sm">
          {(
            [
              ["Purpose", trade.purpose],
              ["Strategy", trade.strategy],
              ["Tags", trade.tags.join(", ")],
              ["Notes", trade.notes],
            ] as const
          )
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="font-medium text-muted">{label}</dt>
                <dd className="break-words whitespace-pre-wrap">{value}</dd>
              </div>
            ))}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          ref={editButton}
          variant="outline"
          aria-expanded={editing}
          onClick={() => setEditing(true)}
        >
          {trade.canChangeFinancialDetails ? "Edit trade" : "Edit context"}
        </Button>
        {trade.canChangeFinancialDetails && (
          <Button
            variant="outline"
            disabled={editing}
            onClick={() => {
              remove.reset();
              dialog.current?.showModal();
            }}
          >
            Delete trade
          </Button>
        )}
      </div>
      {editing && (
        <EtfTradeForm
          trade={trade}
          accounts={[account]}
          token={token}
          queryKey={queryKey}
          onCancel={finishEditing}
          onUnavailable={() => onEntryClosed(unavailableTrade)}
          onAccessDenied={() => onEntryClosed(deniedSave)}
          onSaved={() => {
            setNotice("Trade updated.");
            finishEditing();
          }}
        />
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-positive">
          {notice}
        </p>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={deleteTitle}
        className="ui-dialog"
        onCancel={(event) => {
          if (remove.isPending) event.preventDefault();
        }}
      >
        <h4 id={deleteTitle} className="font-semibold">
          Delete this ETF trade?
        </h4>
        <p className="my-3 text-sm">
          This removes the {securityName(trade)} trade and reverses its effect on the holding and
          brokerage cash. Deleting your last trade in an ETF also removes its saved market prices.
        </p>
        {remove.isError && (
          <p role="alert" className="mb-3 text-sm text-danger">
            {remove.error instanceof EtfTradeApiError && remove.error.detail
              ? remove.error.detail
              : "FinScope couldn’t confirm the deletion. Check the trade history before trying again."}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            autoFocus
            disabled={remove.isPending}
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Deleting…" : "Delete trade"}
          </Button>
        </div>
      </dialog>
    </li>
  );
}

function HoldingCard({
  account,
  token,
  queryKey,
  holding,
  trades,
  onEntryClosed,
}: HoldingProps & {
  holding: EtfHolding;
  trades: EtfTrade[];
  onEntryClosed: (notice: Notice) => void;
}) {
  const [pricing, setPricing] = useState(false);
  const [notice, setNotice] = useState("");
  const priceButton = useRef<HTMLButtonElement>(null);
  const { marketPrice } = holding;
  const name = securityName(holding);
  const priceAction = marketPrice ? "Update price" : "Enter price";

  function finishPricing() {
    setPricing(false);
    priceButton.current?.focus();
  }

  return (
    <article className="min-w-0 rounded-lg border border-line p-4">
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{name}</h4>
        <span className="text-sm text-muted">
          {marketPrice ? (
            <>
              Priced on <time dateTime={marketPrice.date}>{formatDate(marketPrice.date)}</time>
            </>
          ) : holding.valuation === "closed" ? (
            "Closed position"
          ) : (
            "Awaiting price"
          )}
        </span>
      </header>
      <Metrics
        entries={[
          ["Units", holding.units],
          ["Remaining cost basis", formatPreciseSgd(holding.costBasis)],
          [
            "Average cost per unit",
            holding.averageCost === null ? "—" : formatPreciseSgd(holding.averageCost),
          ],
          ["Total fees", formatSgd(holding.fees)],
          ["Realised P&L", formatPreciseSgd(holding.realisedPnl)],
          ["Market price per unit", marketPrice ? formatPreciseSgd(marketPrice.price) : "—"],
          [
            "Market value",
            holding.marketValue === null ? "—" : formatPreciseSgd(holding.marketValue),
          ],
          [
            "Unrealised P&L",
            holding.unrealisedPnl === null ? "—" : formatPreciseSgd(holding.unrealisedPnl),
          ],
        ]}
      />
      {holding.valuation !== "closed" && (
        <Button
          ref={priceButton}
          className="mt-3"
          variant="outline"
          aria-label={`${priceAction} for ${name}`}
          aria-expanded={pricing}
          onClick={() => {
            setNotice("");
            setPricing(true);
          }}
        >
          {priceAction}
        </Button>
      )}
      {pricing && (
        <MarketPriceForm
          holding={holding}
          name={name}
          token={token}
          queryKey={queryKey}
          onCancel={finishPricing}
          onAccessDenied={() => onEntryClosed(deniedPrice)}
          onSaved={(saved) => {
            const later =
              marketPrice && marketPrice.date > saved.date
                ? ` The valuation still uses the later quote from ${formatDate(marketPrice.date)}.`
                : "";
            setNotice(
              `Saved ${formatPreciseSgd(saved.price)} for ${formatDate(saved.date)}.${later}`,
            );
            finishPricing();
          }}
        />
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-positive">
          {notice}
        </p>
      )}
      <details className="mt-4 border-t border-line pt-3">
        <summary className="min-h-9 cursor-pointer text-sm font-semibold">
          Trades and cash movements
        </summary>
        <ul className="divide-y divide-line">
          {trades.map((trade) => (
            <TradeHistoryEntry
              key={trade.id}
              account={account}
              token={token}
              queryKey={queryKey}
              trade={trade}
              onEntryClosed={onEntryClosed}
            />
          ))}
        </ul>
      </details>
    </article>
  );
}

export function BrokerageHoldings({
  account,
  headingId,
  headingRef: heading,
  token,
  queryKey,
  onAccountUnavailable,
}: HoldingProps & {
  account: LabeledAccount<AccountWithBalance>;
  headingId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onAccountUnavailable: () => void;
}) {
  const [notice, setNotice] = useState<Notice>();
  const client = useQueryClient();
  const holdingsKey = holdingsQueryKey(queryKey);
  const holdings = useQuery<Awaited<ReturnType<typeof getBrokerageHoldings>> | null>({
    queryKey: [...holdingsKey, account.id],
    queryFn: async ({ signal, queryKey: requestKey }) => {
      try {
        return await getBrokerageHoldings(token, account.id, signal);
      } catch (error) {
        if (isAccessError(error)) discardCachedReads(client, holdingsKey, requestKey);
        else if (isNotFound(error)) discardCachedReads(client, requestKey, requestKey);
        throw error;
      }
    },
    retry: (count, error) => !isAccessError(error) && !isNotFound(error) && count < 1,
  });
  const accessDenied = isAccessError(holdings.error);
  const unavailable = isNotFound(holdings.error);
  const blocked = accessDenied || unavailable;
  const loading = holdings.isPending || (holdings.data === null && holdings.isFetching);
  const data = blocked ? undefined : holdings.data;

  useEffect(() => {
    if (unavailable) onAccountUnavailable();
  }, [onAccountUnavailable, unavailable]);

  function closeEntry(outcome: Notice) {
    setNotice(outcome);
    heading.current?.focus();
  }

  return (
    <section aria-labelledby={headingId} className="ui-card min-w-0 p-5 sm:p-6">
      <div className="mb-4">
        <h3
          ref={heading}
          tabIndex={-1}
          className="text-base font-semibold [overflow-wrap:anywhere]"
        >
          {account.label}
        </h3>
        <p className="mt-1 text-sm text-muted">
          Current cash balance{" "}
          <span className="inline-block max-w-full break-all font-semibold text-ink tabular-nums">
            {formatPreciseSgd(account.balance)}
          </span>
        </p>
      </div>
      {!blocked && notice && (
        <StateMessage kind={notice.error ? "error" : "success"} className="mb-3">
          {notice.message}
        </StateMessage>
      )}
      {loading && <StateMessage kind="loading">Loading holdings…</StateMessage>}
      {holdings.isError && !loading && (
        <div className="mb-3">
          <StateMessage kind="error">
            {accessDenied
              ? "Your session no longer has access. Sign out and try again."
              : unavailable
                ? "This brokerage account is no longer available."
                : data
                  ? "FinScope couldn’t refresh these holdings. They may be out of date."
                  : "FinScope couldn’t load these holdings."}
          </StateMessage>
          {!blocked && (
            <Button
              variant="outline"
              className="mt-3"
              onClick={() => {
                heading.current?.focus();
                void holdings.refetch();
              }}
            >
              Try again
            </Button>
          )}
        </div>
      )}
      {data?.holdings.length === 0 && (
        <StateMessage kind="empty">No ETF trades recorded in this brokerage account.</StateMessage>
      )}
      <div className="grid gap-3">
        {data?.holdings.map((holding) => (
          <HoldingCard
            key={JSON.stringify([holding.ticker, holding.exchange])}
            account={account}
            token={token}
            queryKey={queryKey}
            holding={holding}
            trades={data.trades.filter(
              (trade) => trade.ticker === holding.ticker && trade.exchange === holding.exchange,
            )}
            onEntryClosed={closeEntry}
          />
        ))}
      </div>
    </section>
  );
}
