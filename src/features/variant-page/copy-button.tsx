"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const COPY_FEEDBACK_MS = 1800;

export interface CopyValueButtonProps {
  /** Exact text written to the clipboard when activated. */
  value: string;
  /** Accessible name for the button (e.g. "Copy variant ID", "Copy rsID"). */
  ariaLabel: string;
  /** Optional tooltip while idle; defaults to `ariaLabel`. */
  title?: string;
  /** "md" beside the hero H1, "sm" inline beside a metadata fact value. */
  size?: "sm" | "md";
  className?: string;
}

function fallbackCopy(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

type CopyFeedback = Readonly<{
  value: string;
  status: "idle" | "copied" | "failed";
}>;

/**
 * Compact one-click copy control designed for the `#584199` hero band.
 * Keeps `VariantHero` a Server Component by isolating clipboard interaction here.
 */
export function CopyValueButton({
  value,
  ariaLabel,
  title,
  size = "md",
  className,
}: CopyValueButtonProps) {
  const [feedback, setFeedback] = useState<CopyFeedback>({ value, status: "idle" });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    requestIdRef.current += 1;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [value]);

  const scheduleReset = (requestId: number, targetValue: string) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!mountedRef.current || requestIdRef.current !== requestId) return;
      timerRef.current = null;
      setFeedback({ value: targetValue, status: "idle" });
    }, COPY_FEEDBACK_MS);
  };

  const handleCopy = async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const targetValue = value;
    let ok = false;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(targetValue);
      ok = true;
    } catch {
      ok = fallbackCopy(targetValue);
    }
    if (!mountedRef.current || requestIdRef.current !== requestId) return;
    setFeedback({ value: targetValue, status: ok ? "copied" : "failed" });
    scheduleReset(requestId, targetValue);
  };

  const status = feedback.value === value ? feedback.status : "idle";
  const copied = status === "copied";
  const failed = status === "failed";
  const iconClass = size === "sm" ? "size-3.5" : "size-4";

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={handleCopy}
        aria-label={ariaLabel}
        title={copied ? "Copied" : (title ?? ariaLabel)}
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-[5px] border border-white/30 bg-white/[.08] text-white transition-colors",
          "hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
          size === "sm" ? "size-7 sm:size-6" : "size-9 sm:size-8",
          className,
        )}
      >
        {copied ? (
          <CheckIcon className={iconClass} aria-hidden="true" />
        ) : (
          <CopyIcon className={iconClass} aria-hidden="true" />
        )}
      </button>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={
          copied
            ? "text-xs font-semibold text-white"
            : failed
              ? "text-xs font-medium text-white/85"
              : "sr-only"
        }
      >
        {copied ? "Copied" : failed ? "Copy failed" : ""}
      </span>
    </span>
  );
}
