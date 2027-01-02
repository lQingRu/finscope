import { useId } from "react";
import type { ReactNode } from "react";
import { Button } from "../../shared/ui/button";
import { StateMessage } from "../../shared/ui/state-message";

// Sections share the Overview grid: "full" takes a whole row, "half" pairs with its neighbour on wide screens.
export function OverviewSection({ title, span, action, children }: {
  title: string;
  span: "full" | "half";
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="ui-card overview-section" data-span={span} aria-labelledby={id}>
      <div className="overview-section-header">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function SectionError({ isRetrying, onRetry, children }: {
  isRetrying: boolean;
  onRetry: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <StateMessage kind="error">{children}</StateMessage>
      <Button variant="outline" disabled={isRetrying} onClick={onRetry}>Try again</Button>
    </div>
  );
}
