import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import Link from "@/components/DatasetLink";
import { cardLift, cn, focusRing } from "@/lib/utils";

export interface QuickLinkCardProps {
  href: string;
  title: string;
  meta?: string;
  description: string;
  icon: ReactNode;
}

export default function QuickLinkCard({
  href,
  title,
  meta,
  description,
  icon,
}: QuickLinkCardProps) {
  return (
    <Link
      href={href}
      className={cn(
        "group flex h-full items-start gap-4 rounded-md border border-[#dcd9e4] bg-white p-5 shadow-[0_1px_2px_rgba(27,24,38,0.03)]",
        cardLift,
        "hover:border-[#584199]/45 hover:shadow-[0_10px_24px_-10px_rgba(40,24,84,0.16)]",
        focusRing,
      )}
    >
      <span className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-[#584199]/12 bg-[#584199]/[0.07] text-[#584199] transition-colors duration-150 group-hover:border-[#584199]/25 group-hover:bg-[#584199]/[0.12]">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-heading text-[16px] font-bold leading-snug text-foreground transition-colors duration-150 group-hover:text-[#584199]">
          {title}
        </div>
        {meta ? (
          <div className="mt-1.5">
            <span className="inline-block rounded-md border border-[#584199]/15 bg-[#584199]/[0.07] px-2 py-0.5 text-[12px] font-semibold leading-[1.35] tabular-nums text-[#4b3588]">
              {meta}
            </span>
          </div>
        ) : null}
        {/* /70, not the /60 this line carried: 3.90:1 fails AA at 14px. */}
        <p className={`text-[14px] leading-[1.5] text-foreground/70 ${meta ? "mt-2" : "mt-1"}`}>
          {description}
        </p>
      </div>
      <ArrowRight
        size={18}
        strokeWidth={1.9}
        aria-hidden="true"
        className="ml-1 shrink-0 self-center text-[#716b79] transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-[#584199] motion-reduce:group-hover:translate-x-0"
      />
    </Link>
  );
}
