import Link from "@/components/DatasetLink";
import { cn, focusRing } from "@/lib/utils";

export interface Crumb {
  label: string;
  href?: string;
  /** Extra classes for this crumb's own text, e.g. `first-letter:uppercase`
      for a label whose stored casing is not its display casing. Per-crumb
      rather than a prop on the trail: each of the seven pages that renders a
      Breadcrumb terminates it with a different kind of identifier. */
  className?: string;
}

/** Shared breadcrumb trail; the last item (no href) renders as the current page. */
export default function Breadcrumb({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-6 text-sm text-muted-foreground font-heading">
      <ol className="flex flex-wrap items-center gap-2 list-none p-0 m-0">
        {items.map((c, i) => (
          <li key={i} className="inline-flex items-center gap-2">
            {i > 0 && <span aria-hidden="true">/</span>}
            {c.href ? (
              <Link
                href={c.href}
                className={cn("rounded-sm hover:text-foreground transition-hand", focusRing, c.className)}
              >
                {c.label}
              </Link>
            ) : (
              <span
                aria-current={i === items.length - 1 ? "page" : undefined}
                className={cn("text-foreground font-bold", c.className)}
              >
                {c.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
