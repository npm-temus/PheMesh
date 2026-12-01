import Link from "@/components/DatasetLink";
import { ArrowRight, ArrowUpRight } from "lucide-react";

export interface RelatedLink {
  label: string;
  href: string;
  sublabel?: string;
}

export function RelatedLinksCard({
  id,
  title,
  description,
  items,
  external = false,
}: {
  id: string;
  title: string;
  description?: string;
  items: readonly RelatedLink[];
  external?: boolean;
}) {
  if (items.length === 0) return null;
  const Icon = external ? ArrowUpRight : ArrowRight;

  return (
    <section aria-labelledby={id} className="min-w-0 overflow-hidden border-wobbly border border-border bg-white">
      <div className="border-b border-border px-5 py-4">
        <h2 id={id} className="font-heading text-sm font-semibold">{title}</h2>
        {description ? <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{description}</p> : null}
      </div>
      <ul className="divide-y divide-border px-3 py-1">
        {items.map((item) => {
          const content = <>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block">{item.label}</span>
              {item.sublabel ? <span className="mt-0.5 block text-xs text-muted-foreground">{item.sublabel}</span> : null}
            </span>
            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            {external ? <span className="sr-only"> (opens in a new tab)</span> : null}
          </>;
          const className = "flex min-h-11 items-center justify-between gap-3 border-wobbly-sm px-2 py-2 text-sm font-medium text-accent-secondary transition-colors hover:bg-muted hover:underline";
          return (
            <li key={item.href}>
              {external ? (
                <a href={item.href} target="_blank" rel="noopener noreferrer" className={className}>{content}</a>
              ) : (
                <Link href={item.href} prefetch={false} className={className}>{content}</Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
