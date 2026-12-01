import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS, datasetFromPathname, datasetHref } from "@/lib/datasets";
import { DatasetProvider } from "./DatasetProvider";
import { GeneHero } from "@/features/gene-page/gene-hero";
import { GenePhenotypeTable } from "@/features/visualizations-next/gene-locus/components/gene-phenotype-table";

const navigation = vi.hoisted(() => ({
  pathname: "/datasets/ukb-saige/pheno/250.2",
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push }),
}));
import {
  DatasetAboutLink,
  DatasetAccessStatus,
  DatasetBrand,
  DatasetGenomeBuild,
  DatasetSelector,
} from "./DatasetSelector";

describe("dataset selection", () => {
  it("shows the selected study and switches to the new study's home", () => {
    render(<DatasetProvider><DatasetSelector /></DatasetProvider>);
    const selector = screen.getByRole("combobox", { name: "Dataset" });
    expect(selector).toHaveValue("ukb-saige");
    for (const dataset of DATASETS) {
      expect(screen.getByRole("option", { name: dataset.name })).toHaveValue(
        dataset.id,
      );
    }
    fireEvent.change(selector, { target: { value: "ukb-topmed" } });
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(
      datasetHref(DATASETS[1]),
    );
  });

  it("offers a single combined all-datasets option from any study", () => {
    render(<DatasetProvider><DatasetSelector /></DatasetProvider>);
    const selector = screen.getByRole("combobox", { name: "Dataset" });
    const allOption = screen.getByRole("option", { name: `All datasets (${DATASETS.length} biobanks)` });
    expect(allOption).toHaveValue("all-datasets");
    expect(screen.queryByRole("option", { name: /Compare variant/i })).not.toBeInTheDocument();
    fireEvent.change(selector, { target: { value: "all-datasets" } });
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/search");
  });

  it.each(["/", "/search", "/variants/compare", "/about/all"])("claims no single study on %s, selects the unified all-datasets option, and leaves it for any study chosen", (multiPath) => {
    const originalPath = navigation.pathname;
    navigation.pathname = multiPath;
    navigation.push.mockReset();
    try {
      render(
        <DatasetProvider><DatasetAccessStatus /><DatasetSelector /><DatasetBrand /><DatasetGenomeBuild /><DatasetAboutLink /></DatasetProvider>,
      );
      const selector = screen.getByRole("combobox", { name: "Dataset" });
      expect(selector).toHaveValue("all-datasets");
      expect(screen.getAllByText("All datasets")).toHaveLength(2);
      expect(screen.queryByText("GRCh38")).not.toBeInTheDocument();
      expect(screen.queryByText("GRCh37")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Search all datasets" })).toHaveAttribute("href", "/");
      expect(screen.getByText("Genome build varies by dataset")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/about/all");
      // The URL names the local dataset by default; choosing it here is still a move.
      fireEvent.change(selector, { target: { value: "local" } });
      expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/local");
      fireEvent.change(selector, { target: { value: "all-datasets" } });
      expect(navigation.push).toHaveBeenCalledTimes(1);
    } finally {
      navigation.pathname = originalPath;
    }
  });

  it("labels older studies with their build and uses a scoped home link", () => {
    render(
      <DatasetProvider>
        <DatasetAccessStatus />
        <DatasetBrand />
        <DatasetGenomeBuild />
      </DatasetProvider>,
    );
    expect(screen.getByText("Public dataset")).toBeInTheDocument();
    expect(screen.getByText("GRCh37")).toBeInTheDocument();
    expect(screen.getByText("Genome build GRCh37")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "UK Biobank HRC-imputed home" }),
    ).toHaveAttribute("href", "/datasets/ukb-saige");
  });

  it("keeps the local release as the default and respects dataset path boundaries", () => {
    expect(datasetFromPathname("/pheno/Bili").id).toBe("local");
    expect(datasetFromPathname("/datasets/ukb-topmed/pheno/250.2").id).toBe(
      "ukb-topmed",
    );
    expect(datasetFromPathname("/datasets/ukb-topmed-extra").id).toBe("local");
  });

  it.each([
    { id: "bbj", name: "BioBank Japan PheWeb", build: "GRCh37", next: "ckb" },
    { id: "ckb", name: "China Kadoorie Biobank", build: "GRCh38", next: "bbj" },
  ])("shows $name with its own build and switches without carrying coordinates", ({ id, name, build, next }) => {
    const originalPath = navigation.pathname;
    navigation.pathname = `/datasets/${id}/region/T2D/12%3A112240000-112250000`;
    try {
      render(<DatasetProvider><DatasetSelector /><DatasetBrand /><DatasetGenomeBuild /></DatasetProvider>);
      expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue(id);
      expect(screen.getByRole("link", { name: `${name} home` })).toHaveAttribute("href", `/datasets/${id}`);
      expect(screen.getByText(`Genome build ${build}`)).toBeInTheDocument();
      fireEvent.change(screen.getByRole("combobox", { name: "Dataset" }), { target: { value: next } });
      expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/datasets/${next}`);
    } finally {
      navigation.pathname = originalPath;
    }
  });

  it("keeps the existing gene view's build and both result links in the selected study", () => {
    render(
      <DatasetProvider>
        <GeneHero symbol="HBB" />
        <GenePhenotypeTable
          canonicalGeneName="HBB"
          canPlot={false}
          rows={[
            {
              trait: "250.2",
              trait_label: "Diabetes",
              ancestry: "study-cohort",
              best_pval: 1e-10,
              best_variant_id: "1:100:A:G",
              beta: null,
              se: null,
              af: null,
              consequence: null,
            },
          ]}
        />
      </DatasetProvider>,
    );
    expect(screen.getByText("GRCh37")).toBeInTheDocument();
    for (const name of ["Phenotype Manhattan", "Variant PheWAS"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toMatch(
        /^\/datasets\/ukb-saige\//,
      );
    }
  });

  it("uses mounted metadata for the local selector and branding without changing public study labels", () => {
    const originalPath = navigation.pathname;
    navigation.pathname = "/local";
    const local = { ...LOCAL_DATASET, name: "Documented cohort R4", shortName: "Cohort R4" };
    const { rerender } = render(<DatasetProvider localDataset={local}><DatasetSelector /><DatasetBrand /></DatasetProvider>);
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("local");
    expect(screen.getByRole("option", { name: local.name })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `${local.name} home` })).toHaveTextContent("Cohort R4");
    expect(screen.getByRole("link", { name: `${local.name} home` })).toHaveAttribute("href", "/local");
    navigation.pathname = originalPath;
    rerender(<DatasetProvider localDataset={local}><DatasetSelector /><DatasetBrand /></DatasetProvider>);
    expect(screen.getByRole("link", { name: "UK Biobank HRC-imputed home" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: local.name })).toBeInTheDocument();
  });

  it("shows a scoped About link on study routes and uses local.shortName in pending status when switching to local", () => {
    const originalPath = navigation.pathname;
    navigation.pathname = "/datasets/ukb-saige";
    let resolvePush!: () => void;
    navigation.push.mockImplementationOnce(() => new Promise<void>((resolve) => { resolvePush = resolve; }));
    const local = { ...LOCAL_DATASET, name: "Documented cohort R4", shortName: "Cohort R4" };
    try {
      render(
        <DatasetProvider localDataset={local}>
          <DatasetSelector />
          <DatasetAboutLink />
        </DatasetProvider>,
      );
      expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/datasets/ukb-saige/about");
      fireEvent.change(screen.getByRole("combobox", { name: "Dataset" }), { target: { value: "local" } });
      expect(screen.getByRole("status")).toHaveTextContent("Opening Cohort R4…");
      expect(screen.getByRole("status")).not.toHaveTextContent("Local");
    } finally {
      resolvePush?.();
      navigation.pathname = originalPath;
      navigation.push.mockReset();
    }
  });

  it("suppresses the native select chevron with appearance-none and hides the custom icon in forced-colors", () => {
    const { container, rerender } = render(<DatasetProvider><DatasetSelector /></DatasetProvider>);
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveClass("appearance-none");
    const chevron = container.querySelector("svg.pointer-events-none");
    expect(chevron?.getAttribute("class")).toContain("forced-colors:hidden");

    rerender(<DatasetProvider><DatasetSelector recovery /></DatasetProvider>);
    expect(screen.getByRole("combobox", { name: "Choose another dataset" })).toHaveClass("appearance-none");
  });

  it("globally centers native select text and suppresses customizable-select ::picker-icon outside forced-colors", () => {
    const css = readFileSync(`${process.cwd()}/src/app/globals.css`, "utf8");
    const selectRule = css.match(/select:not\(\[multiple\]\):not\(\[size\]\),\s*select:not\(\[multiple\]\)\[size="1"\]\s*\{[^}]*\}/)?.[0] ?? "";
    expect(selectRule).toContain("appearance: none;");
    expect(selectRule).toContain("align-items: center;");
    expect(selectRule).toContain("align-content: center;");

    const pickerIconRule = css.match(/select:not\(\[multiple\]\):not\(\[size\]\)::picker-icon,\s*select:not\(\[multiple\]\)\[size="1"\]::picker-icon\s*\{[^}]*\}/)?.[0] ?? "";
    expect(pickerIconRule).toContain("display: none;");
    expect(pickerIconRule).toContain("content: none;");

    const forcedColorsBlock = css.match(/@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(forcedColorsBlock).toContain("::picker-icon");
    expect(forcedColorsBlock).toContain("display: revert;");
  });

  it("organizes all 20 datasets into local and ancestry optgroups and omits empty groups in recovery mode", () => {
    const { container, rerender } = render(<DatasetProvider><DatasetSelector /></DatasetProvider>);
    const optgroups = [...container.querySelectorAll("select optgroup")];
    expect(optgroups.map((group) => group.getAttribute("label"))).toEqual([
      "Local release",
      "East Asian cohorts",
      "European biobanks",
      "African cohorts",
      "South Asian cohorts",
      "Admixed American cohorts",
      "Multi-ancestry & Global Meta-analyses",
      "Middle Eastern",
    ]);

    const optionsByGroup = Object.fromEntries(
      optgroups.map((group) => [
        group.getAttribute("label"),
        [...group.querySelectorAll("option")].map((option) => option.getAttribute("value")),
      ]),
    );
    expect(optionsByGroup).toEqual({
      "Local release": ["local"],
      "East Asian cohorts": ["tpmi", "bbj", "ckb", "koges"],
      "European biobanks": ["ukb-topmed", "ukb-saige", "finngen-r13", "estbb", "cartagene", "estbb-ukb-nmr"],
      "African cohorts": ["pan-ukbb-afr"],
      "South Asian cohorts": ["pan-ukbb-csa"],
      "Admixed American cohorts": ["pan-ukbb-amr"],
      "Multi-ancestry & Global Meta-analyses": ["mgi-biovu", "clsa", "ukb-imaging", "finngen-mvp-ukbb", "helios-sg"],
      "Middle Eastern": ["qgp"],
    });

    // Recovery mode on a single-cohort group omits that empty optgroup cleanly.
    const originalPath = navigation.pathname;
    navigation.pathname = "/datasets/qgp";
    try {
      rerender(<DatasetProvider><DatasetSelector recovery /></DatasetProvider>);
      const recoveryGroups = [...container.querySelectorAll("select optgroup")].map((group) =>
        group.getAttribute("label"),
      );
      expect(recoveryGroups).toEqual([
        "Local release",
        "East Asian cohorts",
        "European biobanks",
        "African cohorts",
        "South Asian cohorts",
        "Admixed American cohorts",
        "Multi-ancestry & Global Meta-analyses",
      ]);
      expect(container.querySelector('option[value="qgp"]')).toBeNull();
    } finally {
      navigation.pathname = originalPath;
    }
  });

  it("assigns cohort-appropriate default LD super-populations and leaves multi-ancestry studies unset", () => {
    const byId = Object.fromEntries(DATASETS.map((dataset) => [dataset.id, dataset.defaultLdPopulation]));
    expect(byId).toEqual({
      local: undefined,
      "ukb-topmed": "EUR",
      "ukb-saige": "EUR",
      "finngen-r13": "EUR",
      estbb: "EUR",
      cartagene: "EUR",
      "estbb-ukb-nmr": "EUR",
      "mgi-biovu": undefined,
      clsa: undefined,
      "ukb-imaging": undefined,
      "finngen-mvp-ukbb": undefined,
      tpmi: "EAS",
      bbj: "EAS",
      ckb: "EAS",
      koges: "EAS",
      qgp: undefined,
      "pan-ukbb-afr": "AFR",
      "pan-ukbb-csa": "SAS",
      "pan-ukbb-amr": "AMR",
      "helios-sg": undefined,
    });
  });

  it("defaults / to All datasets and omits local dataset options when no local release is mounted", () => {
    const originalPath = navigation.pathname;
    navigation.pathname = "/";
    navigation.push.mockReset();
    try {
      const { container, rerender } = render(
        <DatasetProvider localAvailable={false}>
          <DatasetAccessStatus />
          <DatasetSelector />
          <DatasetBrand />
          <DatasetGenomeBuild />
          <DatasetAboutLink />
        </DatasetProvider>,
      );

      const selector = screen.getByRole("combobox", { name: "Dataset" });
      expect(selector).toHaveValue("all-datasets");
      expect(container.querySelector('optgroup[label="Local release"]')).toBeNull();
      expect(container.querySelector('option[value="local"]')).toBeNull();
      expect(screen.queryByRole("option", { name: /Local dataset/i })).not.toBeInTheDocument();
      expect(
        screen.getByRole("option", { name: `All datasets (${PUBLIC_DATASETS.length} biobanks)` }),
      ).toHaveValue("all-datasets");

      const optgroupLabels = [...container.querySelectorAll("select optgroup")].map((group) =>
        group.getAttribute("label"),
      );
      expect(optgroupLabels).toEqual([
        "East Asian cohorts",
        "European biobanks",
        "African cohorts",
        "South Asian cohorts",
        "Admixed American cohorts",
        "Multi-ancestry & Global Meta-analyses",
        "Middle Eastern",
      ]);

      expect(screen.getAllByText("All datasets")).toHaveLength(2);
      expect(screen.queryByText("No local dataset")).not.toBeInTheDocument();
      expect(screen.queryByText("GRCh38")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Search all datasets" })).toHaveAttribute("href", "/");
      expect(screen.getByText("Genome build varies by dataset")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/about/all");

      // Re-selecting All datasets while already on / is a no-op; picking a study navigates there.
      fireEvent.change(selector, { target: { value: "all-datasets" } });
      expect(navigation.push).not.toHaveBeenCalled();
      fireEvent.change(selector, { target: { value: "ukb-saige" } });
      expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/datasets/ukb-saige");

      // Unmounted local subpages (e.g. /phenotypes) keep the unselected local fallback and still allow switching.
      navigation.pathname = "/phenotypes";
      navigation.push.mockReset();
      rerender(
        <DatasetProvider localAvailable={false}>
          <DatasetAccessStatus />
          <DatasetSelector />
          <DatasetBrand />
          <DatasetGenomeBuild />
        </DatasetProvider>,
      );
      expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("");
      expect(screen.getByText("No local dataset")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "PheMesh home" })).toHaveAttribute("href", "/");
      expect(screen.getByRole("link", { name: "PheMesh home" })).not.toHaveTextContent("Local");
      expect(screen.getByText("Genome build varies by dataset")).toBeInTheDocument();
      fireEvent.change(screen.getByRole("combobox", { name: "Dataset" }), { target: { value: "all-datasets" } });
      expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/search");

      navigation.pathname = "/datasets/ukb-saige";
      navigation.push.mockReset();
      rerender(
        <DatasetProvider localAvailable={false}>
          <DatasetSelector />
          <DatasetSelector recovery />
        </DatasetProvider>,
      );
      expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("ukb-saige");
      expect(container.querySelectorAll('option[value="local"]')).toHaveLength(0);
      expect(container.querySelectorAll('optgroup[label="Local release"]')).toHaveLength(0);
      fireEvent.change(screen.getByRole("combobox", { name: "Dataset" }), { target: { value: "all-datasets" } });
      expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/search");
    } finally {
      navigation.pathname = originalPath;
    }
  });
});
