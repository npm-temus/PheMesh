"use client";

import { useId, useState } from "react";
import { InfoIcon } from "lucide-react";
import type { ReadingNote } from "@/features/phenotype-page/reading-notes";
import { cn, focusRing } from "@/lib/utils";

/** Collapsed by default: the notes are reference, not part of the answer. */
export function HowToRead({ notes }: { notes: readonly ReadingNote[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section aria-labelledby={`${panelId}-heading`} className="rounded-[6px] border border-[#e2e4e8] bg-white">
      <h2 id={`${panelId}-heading`} className="text-[length:inherit]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className={cn("flex min-h-[52px] w-full items-center justify-between gap-3 px-4 text-left text-sm font-semibold", focusRing)}
        >
          <span className="inline-flex items-center gap-2.5">
            <InfoIcon className="size-4 text-[#584199]" aria-hidden="true" />
            How to read this page
          </span>
          <span aria-hidden="true" className="text-lg text-[#637086]">{open ? "−" : "+"}</span>
        </button>
      </h2>
      {open ? (
        <div id={panelId} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-x-7 gap-y-4 border-t border-[#eceef2] px-4 pb-[18px] pt-1">
          {notes.map((note) => (
            <div key={note.heading} className="pt-3">
              <h3 className="text-[13px] font-bold">{note.heading}</h3>
              <p className="mt-1 text-[13px] leading-[1.6] text-foreground/75">{note.body}</p>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
