"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { describeBoundaryError } from "@/lib/boundary-error";
import { cn, focusRing } from "@/lib/utils";

const linkClass = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 font-heading text-xs font-semibold uppercase tracking-wide text-foreground hover:bg-muted/70 hover:no-underline transition-hand",
  focusRing,
);

/**
 * The card the app-styled error boundaries render: logs the error, explains
 * it, and offers `retry` and a way home.
 */
export function ErrorCard({
  error,
  retry,
  homeHref,
}: {
  error: unknown;
  retry: () => void;
  homeHref: string;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const { message, digest } = describeBoundaryError(error);

  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="font-heading text-xs uppercase tracking-wide text-sig">Error</p>
        <h1 className="mt-1 font-heading text-2xl font-bold text-foreground">
          Something went wrong
        </h1>
        <p className="mt-2 break-words text-sm text-foreground/70">{message}</p>
        {digest ? (
          <p className="mt-2 font-mono text-xs text-muted-foreground">
            Reference: {digest}
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-solid border-border pt-6">
          <Button
            type="button"
            size="sm"
            className="min-h-11 rounded-[6px]"
            onClick={() => retry()}
          >
            Try again
          </Button>
          {/* Full document navigation recovers even when the home route itself threw. */}
          <a href={homeHref} className={linkClass}>
            Back to home
          </a>
        </div>
      </div>
    </div>
  );
}
