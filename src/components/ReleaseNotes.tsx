import { ExternalLinkIcon } from "lucide-react";
import SectionHeader from "@/components/SectionHeader";
import {
  formatReleaseDate,
  type Inline,
  type ReleaseNote,
  type ReleaseNotesData,
} from "@/lib/release-notes";
import { focusRing } from "@/lib/utils";

function NoteLink({ href, children }: { href: string; children: string }) {
  // The parser only lets http(s) and mailto: through; a mail link opens the
  // reader's mail client, so only a web link leaves the app in a new tab.
  const external = /^https?:/i.test(href);
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      className={`font-medium text-accent-secondary underline underline-offset-2 ${focusRing}`}
    >
      {children}
      {external ? (
        <>
          <ExternalLinkIcon aria-hidden="true" className="ml-1 inline-block h-3 w-3 align-[-1px]" />
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      ) : null}
    </a>
  );
}

/** A note's runs as React elements. Nothing is injected as HTML. */
function Inlines({ tokens }: { tokens: readonly Inline[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.type) {
          case "strong":
            return <strong key={index} className="font-semibold">{token.text}</strong>;
          case "code":
            return (
              <code key={index} className="rounded bg-foreground/[.06] px-1 py-0.5 font-mono text-[0.9em]">
                {token.text}
              </code>
            );
          case "link":
            return <NoteLink key={index} href={token.href}>{token.text}</NoteLink>;
          default:
            return token.text;
        }
      })}
    </>
  );
}

/**
 * One release as a card: name, badge and date on one line, the notes below.
 *
 * Each card is its own size container, and sets its notes in two columns once
 * its content is 48rem wide, whatever the viewport is. That is what keeps the
 * space used: the current release spans the row, and an earlier release that
 * ends up on a row by itself spans it too, so neither leaves a single column of
 * notes down the left of a 1,300px card. A card that shares its row stays at
 * one column.
 */
function ReleaseCard({ release, current = false }: { release: ReleaseNote; current?: boolean }) {
  const Title = current ? "h3" : "h4";
  return (
    <article
      className={
        current
          ? "@container rounded-md border border-[#584199]/25 bg-[#f9f8fc] p-5 sm:p-6"
          : "@container rounded-md border border-[#e2e4e8] bg-white p-5 flex-[1_1_min(100%,22rem)]"
      }
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Title
          className={`font-heading font-bold leading-none tracking-tight ${
            current ? "text-[22px] text-[#584199]" : "text-lg text-foreground"
          }`}
        >
          {/* The full name stays in the outline; the card shows the version alone. */}
          <span className="sr-only">PheWeb release </span>
          {release.version}
        </Title>
        {current ? (
          <span className="self-center rounded-md bg-[#584199] px-2.5 py-1 text-[11px] font-semibold leading-none text-white">
            Current release
          </span>
        ) : null}
        <p className="text-[13px] text-muted-foreground">
          Released <time dateTime={release.date}>{formatReleaseDate(release.date)}</time>
        </p>
      </header>
      <ul
        className={
          current
            ? "mt-4 max-w-[75ch] list-disc pl-5 text-[15px] leading-[1.6] marker:text-[#584199] @3xl:max-w-none @3xl:columns-2 @3xl:gap-x-12"
            : "mt-3 max-w-[75ch] list-disc pl-5 text-[14px] leading-[1.55] marker:text-[#584199] @3xl:max-w-none @3xl:columns-2 @3xl:gap-x-12"
        }
      >
        {release.notes.map((note, index) => (
          // A margin, not `space-y`: in a multi-column list a top margin would
          // push the second column's first note below the first column's.
          <li key={index} className="mb-2 break-inside-avoid last:mb-0">
            <Inlines tokens={note} />
          </li>
        ))}
      </ul>
    </article>
  );
}

/**
 * The home page's release notes: the newest release first and marked as
 * current, then the earlier ones as cards that fill the width. Static -- no data
 * reads, no client script. Renders nothing when there are no releases, so a
 * missing file removes the section instead of leaving a heading over nothing.
 */
export default function ReleaseNotes({ releases, notices }: ReleaseNotesData) {
  if (releases.length === 0) return null;
  const [current, ...previous] = releases;

  return (
    <section className="app-container pb-12 pt-10">
      <SectionHeader eyebrow="What's new" title="Release notes" />

      <div className="mt-6">
        <ReleaseCard release={current} current />
      </div>

      {previous.length > 0 || notices.length > 0 ? (
        <div className="mt-8">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
            <h3 className="text-[12px] font-bold uppercase tracking-[0.08em] text-muted-foreground">
              Previous releases
            </h3>
            {notices.map((notice, index) => (
              <p key={index} className="text-sm text-foreground/70">
                <Inlines tokens={notice} />
              </p>
            ))}
          </div>
          {previous.length > 0 ? (
            // A wrapping row whose cards grow to fill it, not fixed grid tracks:
            // three earlier releases on a two-track row would leave a blank slot
            // beside the third, and any count would leave one on the last row.
            // `min(100%, 22rem)` keeps a phone from overflowing.
            <div className="mt-4 flex flex-wrap gap-4">
              {previous.map((release) => (
                <ReleaseCard key={release.version} release={release} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
