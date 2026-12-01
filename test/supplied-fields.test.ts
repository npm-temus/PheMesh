import { describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { association } from "@/lib/pheweb/public-model";
import { withPublicDataset } from "@/lib/pheweb/dataset-context";
import { PUBLIC_COHORT } from "@/lib/pheweb/public-model";
import { getTraitSeries } from "@/lib/pheweb/queries";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { encodeVariantPayload, decodeVariantPayload } from "@/features/variant-page/dataset";
import { buildStrata } from "@/features/phenotype-page/strata";
import { createAncestryLookup } from "@/lib/ancestry";
import * as source from "@/lib/pheweb/public-source";

vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...(await original<typeof import("@/lib/pheweb/public-source")>()),
  publicPhenotypes: vi.fn(),
  publicTopHits: vi.fn(),
  publicVariant: vi.fn(),
}));

describe("source-supplied fields across page adapters", () => {
  it("carries phenotype participant counts into the page's strata and variant sample counts into its payload", async () => {
    vi.mocked(source.publicPhenotypes).mockResolvedValue([
      association({ phenocode: "one", num_samples: 4321, num_cases: 0, num_controls: 4321 }, true),
      association({ phenocode: "two", num_samples: 9000 }, true),
    ]);
    vi.mocked(source.publicTopHits).mockResolvedValue([]);
    vi.mocked(source.publicVariant).mockResolvedValue({
      identity: association({ chrom: "1", pos: 100, ref: "A", alt: "G", nearest_genes: "HBB", consequence: "intron_variant" }),
      rows: [
        association({ phenocode: "one", pval: 0.1, num_samples: 1234, consequence: "missense_variant" }, true),
        association({ phenocode: "two", pval: 0.2 }, true),
      ],
    });
    await withPublicDataset(getDataset("ukb-topmed")!, ["variant", "1:100:A:G"], async () => {
      const series = getTraitSeries("one");
      const ancestries = [{ id: PUBLIC_COHORT, label: "Study cohort", color: "#584199", pooled: false }];
      expect(buildStrata(series, () => null, createAncestryLookup(ancestries))[0]).toMatchObject({
        numSamples: 4321, numCases: 0, numControls: 4321,
      });
      const source = await variantPhewasSource("1", 100, "A", "G");
      if (source.status !== "ready") throw new Error("Expected ready variant");
      const { rows } = decodeVariantPayload(JSON.parse(JSON.stringify(encodeVariantPayload(source.rows, source.ancestries))));
      expect(rows[0]).toMatchObject({ gene_name: "HBB", consequence: "missense_variant", stats: { [PUBLIC_COHORT]: { num_samples: 1234 } } });
      expect(rows[1]).toMatchObject({ consequence: "intron_variant", stats: { [PUBLIC_COHORT]: { num_samples: 9000 } } });
    });
  });
});
