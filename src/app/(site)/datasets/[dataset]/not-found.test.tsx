import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import DatasetNotFound from "./not-found";
import VariantNotFound from "./variant/[id]/not-found";

const navigation = vi.hoisted(() => ({ pathname: "/datasets/ukb-saige/variant/1%3A100%3AA%3AG" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("@/components/DatasetProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/DatasetProvider")>()),
  useDataset: () => getDataset("ukb-saige")!,
}));

describe("dataset not-found boundary", () => {
  it("names the selected dataset for a missing variant and retains scoped navigation", () => {
    navigation.pathname = "/datasets/ukb-saige/variant/1%3A100%3AA%3AG";
    render(<VariantNotFound />);
    expect(screen.getByRole("heading", { name: "Variant not found" })).toBeInTheDocument();
    expect(screen.getByText(/couldn.t find that variant in UK Biobank HRC-imputed/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", "/datasets/ukb-saige/phenotypes");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("uses a dataset-specific result state for other missing resources", () => {
    navigation.pathname = "/datasets/ukb-saige/pheno/missing";
    render(<DatasetNotFound />);
    expect(screen.getByRole("heading", { name: "Result not found" })).toBeInTheDocument();
    expect(screen.getByText(/couldn.t find that result in UK Biobank HRC-imputed/)).toBeInTheDocument();
  });
});
