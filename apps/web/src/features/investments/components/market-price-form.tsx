import { futureQuoteMessage, marketPriceInput } from "@finscope/contracts/etf-trades";
import type { EtfHolding, MarketPrice, MarketPriceInput } from "@finscope/contracts/etf-trades";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { useForm } from "react-hook-form";
import { isAccessError } from "../../../shared/lib/api-error";
import { discardCachedReads } from "../../../shared/lib/discard-cached-reads";
import { Button } from "../../../shared/ui/button";
import { FormField } from "../../../shared/ui/form-field";
import { useSingaporeToday } from "../../../shared/hooks/use-singapore-today";
import { holdingsQueryKey, MarketPriceApiError, saveMarketPrice } from "../api/etf-trade-api";

export function MarketPriceForm({
  holding,
  name,
  token,
  queryKey,
  onCancel,
  onAccessDenied,
  onSaved,
}: {
  holding: EtfHolding;
  name: string;
  token: string;
  queryKey: readonly string[];
  onCancel: () => void;
  onAccessDenied: () => void;
  onSaved: (saved: MarketPrice) => void;
}) {
  const client = useQueryClient();
  const { today } = useSingaporeToday();
  const headingId = useId();
  const {
    register,
    handleSubmit,
    formState: { errors },
    setError,
    setFocus,
  } = useForm<MarketPriceInput>({
    resolver: zodResolver(marketPriceInput),
    defaultValues: {
      ticker: holding.ticker,
      exchange: holding.exchange,
      currency: "SGD",
      date: today,
      price: "",
    },
  });
  useEffect(() => {
    setFocus("date");
  }, [setFocus]);

  const save = useMutation({
    mutationFn: (values: MarketPriceInput) => saveMarketPrice(token, values),
    onSuccess: async (saved) => {
      await client.invalidateQueries({ queryKey });
      onSaved(saved);
    },
    onError: async (error) => {
      if (isAccessError(error)) {
        onAccessDenied();
        discardCachedReads(client, holdingsQueryKey(queryKey));
        await client.invalidateQueries({ queryKey });
      }
      if (!(error instanceof MarketPriceApiError) || !error.fieldErrors) return;
      const { date, price } = error.fieldErrors;
      if (date) setError("date", { message: date });
      if (price) setError("price", { message: price });
    },
  });
  const hasFieldError = Boolean(errors.date || errors.price);
  const tickerError =
    save.error instanceof MarketPriceApiError ? save.error.fieldErrors?.ticker : undefined;

  return (
    <section aria-labelledby={headingId} className="mt-4 border-t border-line pt-4">
      <h5 id={headingId} className="font-semibold [overflow-wrap:anywhere]">
        Market price for {name}
      </h5>
      <p className="mt-1 text-sm text-muted">
        Saving a price for a date that already has one replaces it.
      </p>
      <form
        noValidate
        className="mt-4"
        onSubmit={handleSubmit((values) => {
          if (values.date > today) {
            setError("date", { message: futureQuoteMessage });
            setFocus("date");
            return;
          }
          save.mutate(values);
        })}
      >
        <fieldset disabled={save.isPending} className="grid min-w-0 gap-4">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <FormField label="Quote date" error={errors.date?.message}>
              {(attributes) => (
                <input
                  {...attributes}
                  required
                  type="date"
                  min="0001-01-01"
                  max={today}
                  {...register("date")}
                />
              )}
            </FormField>
            <FormField label="Market price per unit (SGD)" error={errors.price?.message}>
              {(attributes) => (
                <input
                  {...attributes}
                  required
                  inputMode="decimal"
                  autoComplete="off"
                  {...register("price")}
                />
              )}
            </FormField>
          </div>
          {save.isError && !hasFieldError && (
            <p role="alert" className="text-sm text-danger">
              {tickerError ??
                "FinScope couldn’t confirm the price was saved. Check the holding before trying again."}
            </p>
          )}
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit">{save.isPending ? "Saving…" : "Save price"}</Button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
