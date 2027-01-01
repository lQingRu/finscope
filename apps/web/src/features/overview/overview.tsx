import type { PortfolioValuation } from "@finscope/contracts/etf-trades";
import {
  currentSingaporeMonth,
  customReportingPeriod,
  zeroSgd,
} from "@finscope/contracts/financial-accounts";
import type {
  AccountWithBalance,
  FinancialAccountOverview,
  ReportingPeriod,
} from "@finscope/contracts/financial-accounts";
import { zodResolver } from "@hookform/resolvers/zod";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { Button } from "../../shared/ui/button";
import { FormField } from "../../shared/ui/form-field";
import { StateMessage } from "../../shared/ui/state-message";
import { formatDate, formatSgd, formatPreciseSgd } from "../../shared/utils/financial-format";
import { accountRowId, labelFinancialAccounts } from "../financial-accounts/account-labels";
import { OverviewSection, SectionError } from "./overview-section";

type SectionQuery<T> = Pick<
  UseQueryResult<T | null>,
  "data" | "isError" | "isFetching" | "fetchStatus" | "refetch"
>;

type OverviewProps = {
  current: SectionQuery<FinancialAccountOverview>;
  reporting: SectionQuery<FinancialAccountOverview>;
  portfolio: SectionQuery<PortfolioValuation>;
  period?: ReportingPeriod;
  currentMonth: string;
  onPeriodChange: (period?: ReportingPeriod) => void;
};

const linkStyle = "font-semibold text-accent underline";

export function Overview({
  current,
  reporting,
  portfolio,
  period,
  currentMonth,
  onPeriodChange,
}: OverviewProps) {
  return (
    <div className="overview-grid">
      <CashSection current={current} />
      <HoldingsSection current={current} portfolio={portfolio} />
      <PeriodSection
        reporting={reporting}
        period={period}
        currentMonth={currentMonth}
        onPeriodChange={onPeriodChange}
      />
      <AccountsSection current={current} />
    </div>
  );
}

function CashSection({ current }: Pick<OverviewProps, "current">) {
  return (
    <OverviewSection title="Current cash" span="half">
      {current.isError ? (
        <SectionError isRetrying={current.isFetching} onRetry={() => void current.refetch()}>
          Current cash unavailable.
        </SectionError>
      ) : !current.data ? (
        <StateMessage kind="loading">Loading current cash…</StateMessage>
      ) : current.data.accounts.length === 0 ? (
        <StateMessage kind="empty">
          No cash recorded yet. Open a financial account to start tracking it.
        </StateMessage>
      ) : (
        <>
          <p className="overview-figure" data-featured="true">
            {formatPreciseSgd(current.data.summary.balance)}
          </p>
          <p className="mt-1 text-sm text-muted">
            Across all tracked bank and brokerage accounts, whatever the reporting period.
          </p>
        </>
      )}
    </OverviewSection>
  );
}

function HoldingsSection({ current, portfolio }: Pick<OverviewProps, "current" | "portfolio">) {
  // When accounts fail to load, the portfolio response still describes the holdings.
  const accountsKnown = current.isError || Boolean(current.data);
  const noBrokerage =
    !current.isError && current.data?.accounts.every(({ type }) => type !== "brokerage");
  const unpriced = portfolio.data?.unpricedHoldings;
  return (
    <OverviewSection title="Holdings status" span="half">
      {noBrokerage ? (
        <StateMessage kind="empty">
          No brokerage accounts yet, so there are no holdings to value.
        </StateMessage>
      ) : portfolio.isError ? (
        <SectionError isRetrying={portfolio.isFetching} onRetry={() => void portfolio.refetch()}>
          Portfolio valuation unavailable.
        </SectionError>
      ) : !portfolio.data || !accountsKnown ? (
        <StateMessage kind="loading">Loading portfolio valuation…</StateMessage>
      ) : portfolio.data.valuation === "partial" ? (
        <>
          <p className="text-lg font-semibold text-warning">
            {unpriced} {unpriced === 1 ? "holding awaiting a price" : "holdings awaiting prices"}
          </p>
          <p className="mt-1 text-sm text-muted">
            A portfolio value appears once every holding has a price.
          </p>
        </>
      ) : (
        <>
          <p className="overview-figure">{formatPreciseSgd(portfolio.data.knownSubtotal)}</p>
          <p className="mt-1 text-sm text-muted">
            Portfolio valuation, including tracked cash. No holdings are awaiting prices.
          </p>
        </>
      )}
    </OverviewSection>
  );
}

function PeriodSection({
  reporting,
  period,
  currentMonth,
  onPeriodChange,
}: Pick<OverviewProps, "reporting" | "period" | "currentMonth" | "onPeriodChange">) {
  const loaded = reporting.isError ? undefined : reporting.data?.summary;
  // After a month change, last month's figures stay hidden until the refetch settles.
  const isLastMonth =
    !period && reporting.fetchStatus !== "idle" && loaded && loaded.to < `${currentMonth}-01`;
  const summary = isLastMonth ? undefined : loaded;
  const requested = period ? <PeriodDates {...period} /> : "this month";
  return (
    <OverviewSection title="Period summary" span="full">
      <div className="period-controls">
        {reporting.isError ? (
          <SectionError isRetrying={reporting.isFetching} onRetry={() => void reporting.refetch()}>
            Period summary unavailable for {requested}.
          </SectionError>
        ) : (
          <p role="status" className="text-sm text-muted">
            {summary ? (
              <>
                Reporting period <PeriodDates {...summary} />
              </>
            ) : (
              <>Loading {requested}…</>
            )}
          </p>
        )}
        <ReportingPeriodForm
          period={period}
          currentMonth={currentMonth}
          onChange={onPeriodChange}
        />
      </div>
      {!reporting.isError && (
        <dl className="period-metrics">
          <Metric label="Income" amount={summary?.income} tone="positive" />
          <Metric label="Expenses" amount={summary?.expenses} tone="negative" />
          <Metric
            label="Net cashflow"
            amount={summary?.netCashflow}
            tone={summary?.netCashflow.startsWith("-") ? "negative" : "positive"}
          />
        </dl>
      )}
    </OverviewSection>
  );
}

function AccountsSection({ current }: Pick<OverviewProps, "current">) {
  return (
    <OverviewSection
      title="Financial accounts"
      span="full"
      action={
        <Link to="/accounts" className={`text-sm ${linkStyle}`}>
          Manage accounts
        </Link>
      }
    >
      {current.isError ? (
        <SectionError isRetrying={current.isFetching} onRetry={() => void current.refetch()}>
          FinScope couldn’t load your financial accounts.
        </SectionError>
      ) : !current.data ? (
        <StateMessage kind="loading">Loading your financial accounts…</StateMessage>
      ) : current.data.accounts.length === 0 ? (
        <>
          <StateMessage kind="empty">No financial accounts yet.</StateMessage>
          <Link
            to="/accounts"
            search={{ open: true }}
            className={`mt-2 inline-block text-sm ${linkStyle}`}
          >
            Open your first financial account
          </Link>
        </>
      ) : (
        <ul className="overview-accounts">
          {labelFinancialAccounts(current.data.accounts).map((account) => (
            <li key={account.id}>
              <AccountLink account={account}>{account.label}</AccountLink>
              <span className="font-semibold tabular-nums">
                {formatPreciseSgd(account.balance)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </OverviewSection>
  );
}

function AccountLink({
  account,
  children,
}: {
  account: Pick<AccountWithBalance, "id" | "type">;
  children: ReactNode;
}) {
  return account.type === "brokerage" ? (
    <Link to="/investments" search={{ account: account.id }} className={linkStyle}>
      {children}
    </Link>
  ) : (
    <Link to="/accounts" hash={accountRowId(account.id)} className={linkStyle}>
      {children}
    </Link>
  );
}

function PeriodDates({ from, to }: ReportingPeriod) {
  return (
    <>
      <time dateTime={from}>{formatDate(from)}</time> to <time dateTime={to}>{formatDate(to)}</time>
    </>
  );
}

function ReportingPeriodForm({
  period,
  currentMonth,
  onChange,
}: {
  period?: ReportingPeriod;
  currentMonth: string;
  onChange: (period?: ReportingPeriod) => void;
}) {
  const {
    register,
    handleSubmit,
    reset,
    setFocus,
    watch,
    formState: { errors, isDirty },
  } = useForm<ReportingPeriod>({
    defaultValues: period ?? currentSingaporeMonth(),
    resolver: zodResolver(customReportingPeriod),
  });
  const [from, to] = watch(["from", "to"]);
  const followsMonth = !period && !isDirty;

  useEffect(() => {
    if (followsMonth) reset(currentSingaporeMonth());
  }, [currentMonth, followsMonth, reset]);

  return (
    <form
      aria-label="Select reporting period"
      onSubmit={handleSubmit((input) => onChange(input))}
      noValidate
    >
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,13rem)_auto] sm:justify-start">
        <FormField label="Reporting start date" error={errors.from?.message}>
          {(attributes) => (
            <input
              {...attributes}
              required
              type="date"
              min="0001-01-01"
              max={to || "9999-12-31"}
              {...register("from")}
            />
          )}
        </FormField>
        <FormField label="Reporting end date" error={errors.to?.message}>
          {(attributes) => (
            <input
              {...attributes}
              required
              type="date"
              min={from || "0001-01-01"}
              max="9999-12-31"
              {...register("to")}
            />
          )}
        </FormField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline">
            Apply period
          </Button>
          {period && (
            <Button
              variant="outline"
              onClick={() => {
                // This button unmounts with the custom period, so keep keyboard focus in the form.
                setFocus("from");
                reset(currentSingaporeMonth());
                onChange(undefined);
              }}
            >
              This month
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

function Metric({
  label,
  amount,
  tone,
}: {
  label: string;
  amount?: string;
  tone: "positive" | "negative";
}) {
  return (
    <div className="ui-metric">
      <dt>{label}</dt>
      {amount === undefined ? (
        <dd className="ui-state">Pending</dd>
      ) : (
        <dd className="overview-figure" data-tone={amount === zeroSgd ? undefined : tone}>
          {formatSgd(amount)}
        </dd>
      )}
    </div>
  );
}
