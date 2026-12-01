import { connection } from "next/server";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease } from "@/lib/pheweb/paths";
import { DatasetProvider } from "@/components/DatasetProvider";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import { SiteNav } from "@/components/SiteNav";
import { exportsEnabled } from "@/lib/exports-enabled";
import {
  DatasetAboutLink,
  DatasetAccessStatus,
  DatasetBrand,
  DatasetGenomeBuild,
  DatasetSelector,
} from "@/components/DatasetSelector";

export default async function SiteLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // EXPORTS_ENABLED is a runtime variable, so it must be read per request, not
  // at build. Every data route here is already dynamic; this keeps it true for
  // any route that is ever prerendered, where the value would otherwise freeze
  // into the build (the NEXT_PUBLIC_ trap, reached by another door). See
  // `01-app/02-guides/environment-variables.md`, "Runtime Environment Variables".
  await connection();
  const localAvailable = hasLocalRelease();
  const localDataset = getLocalDataset();
  return (
    <DatasetProvider localDataset={localDataset} localAvailable={localAvailable}>
      <div className="min-h-screen flex flex-col bg-background">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-foreground focus:shadow-md focus:outline-2 focus:outline-transparent focus:ring-2 focus:ring-[#584199]"
        >
          Skip to main content
        </a>
        <div
          role="region"
          aria-label="Dataset switcher"
          className="border-b border-white/[0.08] bg-[#1b1826] leading-[normal] text-white/85"
        >
          <div className="app-container flex flex-col items-stretch gap-1.5 py-1.5 text-[11.5px] font-medium sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
            <DatasetAccessStatus />
            <DatasetSelector />
          </div>
        </div>

        <header className="sticky top-0 z-40 border-b border-[#e2e4e8] bg-white/95 leading-[normal] shadow-[0_1px_2px_rgba(27,24,38,0.03)] backdrop-blur-md">
          <div className="app-container flex min-h-[52px] flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1.5">
            <DatasetBrand />
            <SiteNav />
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
          <ExportsEnabledProvider enabled={exportsEnabled()}>
            {/* The release's strata, for the client components that name and colour an ancestry. */}
            {children}
          </ExportsEnabledProvider>
        </main>

        <footer className="mt-12 border-t border-[#e4e1ec] bg-white/70 leading-[normal]">
          <div className="app-container flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-7 text-[12px] text-[#5e5868]">
            <p className="flex flex-wrap items-center gap-2.5">
              <span>© {new Date().getFullYear()} PheMesh Contributors.</span>
              <span aria-hidden="true" className="h-3 w-px bg-[#dcd9e4]" />
              <a
                href="https://opensource.org/licenses/MIT"
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-[#5e5868]/45 underline-offset-2 transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-2"
              >
                MIT License
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </p>
            <p className="flex items-center gap-2.5">
              <DatasetGenomeBuild />
              <span aria-hidden="true" className="h-3 w-px bg-[#dcd9e4] last:hidden" />
              <DatasetAboutLink />
            </p>
          </div>
        </footer>
      </div>
    </DatasetProvider>
  );
}
