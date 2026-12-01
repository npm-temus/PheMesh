import DatasetLink from "@/components/DatasetLink";
import type { HomeExampleQuery } from "@/lib/pheweb/home-summary";
import { cn } from "@/lib/utils";

export interface ExampleQueriesProps {
  examples: readonly HomeExampleQuery[];
  publicSource: boolean;
}

/**
 * Translucent example search chips displayed beneath the hero search bar,
 * derived from the active dataset's live catalog (one per query kind).
 */
export function ExampleQueries({ examples, publicSource }: ExampleQueriesProps) {
  if (examples.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Example searches"
      className="mt-3.5 flex flex-wrap items-center justify-center gap-2 text-[12.5px] leading-none"
    >
      <span className="font-medium text-white/85">Try:</span>
      {examples.map((example) => (
        <DatasetLink
          key={`${example.kind}:${example.href}`}
          href={example.href}
          prefetch={publicSource ? false : undefined}
          className={cn(
            "inline-flex min-h-[28px] items-center rounded-md border border-white/22 bg-[#1e1244]/28 px-3 py-1 text-white/95 transition-[background-color,border-color,color] duration-150 hover:border-white/45 hover:bg-[#1e1244]/46 hover:text-white focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
            example.kind !== "phenotype" ? "font-mono text-[12px]" : "font-medium",
          )}
        >
          {example.label}
        </DatasetLink>
      ))}
    </div>
  );
}
