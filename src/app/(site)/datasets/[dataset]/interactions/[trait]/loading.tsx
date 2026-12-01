import { heroBandStyle } from "@/lib/utils";

export default function InteractionLoading() {
  return (
    <div data-interaction-page-loading="true">
      <section
        aria-hidden="true"
        className="py-[clamp(16px,2.4vw,26px)] pb-[clamp(20px,2.8vw,30px)] leading-[normal] text-white"
        style={heroBandStyle()}
      >
        <div className="app-container">
          <div className="mb-4 h-4 w-[240px] max-w-full animate-pulse rounded-[3px] bg-white/25 motion-reduce:animate-none" />
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Interaction phenotype</p>
          <div className="h-[clamp(26px,4.2vw,40px)] w-[min(72vw,340px)] animate-pulse rounded-[4px] bg-white/25 motion-reduce:animate-none" />
        </div>
      </section>
      <div role="status" aria-live="polite" className="app-container grid gap-6 pt-6 pb-10">
        <span className="sr-only">Loading interaction results</span>
        <div aria-hidden="true" className="grid gap-6">
          <div className="h-11 w-80 max-w-full animate-pulse rounded-[6px] bg-muted motion-reduce:animate-none" />
          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-[#e2e4e8] sm:grid-cols-2 min-[1100px]:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="h-[72px] bg-white p-3.5">
                <div className="h-3.5 w-36 animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none" />
                <div className="mt-3 h-3 w-48 animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none" />
              </div>
            ))}
          </div>
          <div className="grid h-[380px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground">
            Preparing the interaction Manhattan plot&hellip;
          </div>
          <div className="h-[240px] rounded-[6px] border border-[#e2e4e8] bg-white" />
        </div>
      </div>
    </div>
  );
}
