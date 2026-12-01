"use client";

import { useEffect, useId, useRef, useState } from "react";
import { LinkIcon } from "lucide-react";
import { cn, focusRing } from "@/lib/utils";

function resolveSameOriginLink(buildHref: () => string): string {
  const href = buildHref();
  const url = new URL(href, window.location.origin);
  if (
    !href.startsWith("/") ||
    href.startsWith("//") ||
    url.origin !== window.location.origin ||
    url.username ||
    url.password
  ) {
    throw new TypeError("A shared view must use a same-origin path");
  }
  return url.href;
}

function tryResolveSameOriginLink(buildHref: () => string): string | null {
  try {
    return resolveSameOriginLink(buildHref);
  } catch {
    return null;
  }
}

export type CopyCurrentViewProps =
  | { buildHref: () => string; href?: never; className?: string }
  | { href: string; buildHref?: never; className?: string };

/** Build from committed explorer state at click time (or a server-rendered href). This action never changes browser history. */
export function CopyCurrentView(props: CopyCurrentViewProps) {
  const { className } = props;
  const buildHref = "buildHref" in props ? props.buildHref : undefined;
  const staticHref = "href" in props ? props.href : undefined;
  const resolveHref = () => (buildHref ? buildHref() : staticHref!);
  const id = useId();
  const copyButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const resolveHrefRef = useRef(resolveHref);
  const prevSourceRef = useRef<(() => string) | string | undefined>(buildHref ?? staticHref);
  const activeLinkRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const [fallback, setFallback] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [announcementCount, setAnnouncementCount] = useState(0);
  const [copying, setCopying] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  // Reset a stale status message or fallback link once the explorer view URL changes.
  useEffect(() => {
    const currentResolve = () => (buildHref ? buildHref() : staticHref!);
    resolveHrefRef.current = currentResolve;
    const currentSource = buildHref ?? staticHref;
    if (prevSourceRef.current === currentSource) return;
    prevSourceRef.current = currentSource;
    if (fallback === null && message === "" && !copying) return;
    const nextLink = tryResolveSameOriginLink(currentResolve);
    if (nextLink !== activeLinkRef.current) {
      requestIdRef.current += 1;
      activeLinkRef.current = null;
      setFallback(null);
      setMessage("");
      setCopying(false);
    }
  }, [buildHref, staticHref, fallback, message, copying]);

  useEffect(() => {
    if (fallback === null) return;
    input.current?.focus();
    input.current?.select();
  }, [fallback, announcementCount]);

  const announce = (next: string) => {
    setMessage(next);
    setAnnouncementCount((count) => count + 1);
  };

  const closeFallback = () => {
    activeLinkRef.current = null;
    setFallback(null);
    setMessage("");
    copyButton.current?.focus();
  };

  const copy = async () => {
    if (copying) return;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setCopying(true);
    setMessage("");
    let link: string;
    try {
      link = resolveSameOriginLink(resolveHref);
    } catch {
      activeLinkRef.current = null;
      setFallback(null);
      announce("This view could not be shared. Try again once it has loaded.");
      setCopying(false);
      return;
    }
    activeLinkRef.current = link;
    let awaited = false;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      awaited = true;
      await navigator.clipboard.writeText(link);
      if (!mountedRef.current || requestIdRef.current !== requestId) return;
      if (tryResolveSameOriginLink(resolveHrefRef.current) !== link) {
        activeLinkRef.current = null;
        setFallback(null);
        setMessage("");
        return;
      }
      setFallback(null);
      announce("Link copied. It opens this view using currently available results.");
    } catch {
      if (!mountedRef.current || requestIdRef.current !== requestId) return;
      if (awaited && tryResolveSameOriginLink(resolveHrefRef.current) !== link) {
        activeLinkRef.current = null;
        setFallback(null);
        setMessage("");
        return;
      }
      setFallback(link);
      announce("Clipboard unavailable. Select and copy the link below.");
    } finally {
      if (mountedRef.current && requestIdRef.current === requestId) {
        setCopying(false);
      }
    }
  };

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-y-2", message && "gap-x-3", className)}>
      <button
        ref={copyButton}
        type="button"
        aria-disabled={copying || undefined}
        onClick={copy}
        className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold hover:bg-muted aria-disabled:cursor-wait sm:min-h-[38px]", focusRing)}
      >
        <LinkIcon aria-hidden="true" className="size-3.5" />
        Copy current view
      </button>
      <span role="status" aria-live="polite" aria-atomic="true" className="text-xs text-muted-foreground">
        {message ? <span key={announcementCount}>{message}</span> : null}
      </span>
      {fallback !== null ? (
        <div className="grid w-full min-w-0 gap-1 text-xs text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={id}>Link to this view</label>
            <button
              type="button"
              onClick={closeFallback}
              className={cn("inline-flex min-h-6 items-center rounded px-2 py-0.5 text-xs font-semibold text-foreground hover:bg-muted", focusRing)}
            >
              Close
            </button>
          </div>
          <input
            id={id}
            ref={input}
            type="text"
            readOnly
            value={fallback}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeFallback();
              }
            }}
            className={cn("min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-sm text-foreground", focusRing)}
          />
        </div>
      ) : null}
    </div>
  );
}
