import { Info } from "lucide-react";
import { publicMetadataDataset, publicRouteDataset } from "@/server/page-routes";

/** Parent metadata also covers the terminal native not-found route. No source fetch. */
export async function generateMetadata({ params }: { params: Promise<{ dataset: string }> }) {
  const dataset = publicMetadataDataset((await params).dataset);
  return { title: `${dataset.name} · PheMesh`, description: dataset.description };
}

export default async function PublicDatasetLayout({ params, children }: { params: Promise<{ dataset: string }>; children: React.ReactNode }) {
  const dataset = publicRouteDataset((await params).dataset);
  if (dataset.publicApi !== "pheweb2") {
    return <>{children}</>;
  }
  return (
    <>
      <div className="border-b border-[#e5dfef] bg-[#f7f5fb]">
        <p className="app-container flex items-center gap-2 py-1.5 text-[12px] leading-[1.4] text-[#463d54]">
          <Info size={13} aria-hidden="true" className="shrink-0 text-[#584199]" />
          <span>Analysis groups by ancestry and sex. Groups overlap; they are not independent replications.</span>
        </p>
      </div>
      {children}
    </>
  );
}
