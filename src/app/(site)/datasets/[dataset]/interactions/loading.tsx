export default function InteractionsDirectoryLoading() {
  return (
    <div
      data-interactions-directory-loading="true"
      role="status"
      aria-live="polite"
      className="app-container py-8"
    >
      <span className="sr-only">Loading interaction phenotypes</span>
      <div aria-hidden="true" className="grid gap-6">
        <div className="h-4 w-44 animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none" />
        <div className="h-11 w-80 max-w-full animate-pulse rounded-[6px] bg-muted motion-reduce:animate-none" />
        <div className="h-10 w-[min(100%,42rem)] animate-pulse rounded-[4px] bg-muted motion-reduce:animate-none" />
        <div className="overflow-hidden rounded-md border border-border bg-white">
          <div className="h-10 border-b border-border bg-muted" />
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-14 border-b border-border last:border-b-0 px-4 py-3">
              <div className="h-4 w-64 max-w-full animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
