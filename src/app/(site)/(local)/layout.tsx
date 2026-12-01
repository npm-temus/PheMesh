import { connection } from "next/server";
import { AncestryProvider } from "@/components/AncestryProvider";
import { getAncestryInfos } from "@/lib/pheweb/queries";

export default async function LocalLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const ancestries = getAncestryInfos();
  return <AncestryProvider ancestries={ancestries}>{children}</AncestryProvider>;
}
