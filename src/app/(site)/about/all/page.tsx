import type { Metadata } from "next";
import { renderAllDatasetsAboutPage } from "@/features/site-pages/about";
import { datasetsWithLocal } from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease } from "@/lib/pheweb/paths";

const TITLE = "About · All datasets · PheMesh";

export async function generateMetadata(): Promise<Metadata> {
  const count = datasetsWithLocal(getLocalDataset(), hasLocalRelease()).length;
  const description = `Overview of the PheMesh federated GWAS and PheWAS platform across ${count} datasets, statistical guardrails, connected biobanks, authors, and citation details.`;
  return {
    title: TITLE,
    description,
    openGraph: {
      title: TITLE,
      description,
      siteName: "PheMesh",
      type: "website",
    },
    twitter: {
      card: "summary",
      title: TITLE,
      description,
    },
  };
}

export default async function AllDatasetsAboutRoute() {
  return renderAllDatasetsAboutPage();
}
