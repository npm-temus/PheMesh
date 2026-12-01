import axe from "axe-core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { SINGLE_COHORT_EXPORT_NOTE } from "@/features/variant-page/evidence-header";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { AncestryInfo } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES, SECOND_RELEASE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { PhewasStat, PhewasTraitRow } from "@/lib/pheweb/phewas";

/**
 * THE VARIANT PAGE FOLLOWS THE PAYLOAD'S ANCESTRIES, not a list of its own.
 *
 * The table is columnar by ancestry slot, so a page that disagreed with the server about the
 * strata would put each p-value under the wrong name without anything looking broken. These render
 * the real explorer from payloads that name strata the sample does not have, and from a release
 * with no pooled stratum at all.
 */
const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
const EMPTY: PhewasStat = { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null };

function row(trait: string, label: string, stats: Record<string, Partial<PhewasStat>>, ancestries: readonly AncestryInfo[]): PhewasTraitRow {
  const full = Object.fromEntries(ancestries.map(({ id }) => [id, { ...EMPTY, ...stats[id] }]));
  return {
    trait, trait_label: label, category: "Anthropometry", gene_name: null, consequence: null,
    num_ancestries_tested: Object.values(full).filter((stat) => stat.pval !== null).length, stats: full,
  };
}

const s = (pval: number, beta = 0.1) => ({ pval, beta, se: 0.02, af: 0.3, maf: 0.3 });

function mount(ancestries: readonly AncestryInfo[], rows: PhewasTraitRow[]) {
  return render(<VariantExplorer payload={encodeVariantPayload(rows, ancestries)} variantId="16:53767042:T:C" release={RELEASE} requested={{}} />);
}

const table = () => screen.getByRole("table", { name: "Association results" });
const headers = () => within(table()).getAllByRole("columnheader").map((header) => header.textContent);

beforeEach(() => window.history.replaceState(null, "", "/variant/16%3A53767042%3AT%3AC"));

describe("a release whose strata are Chinese, Malay, Indian and a pooled Trans-ethnic", () => {
  const rows = () => [
    row("bmi", "Body mass index", { chinese: s(1e-9), malay: s(0.2), trans: s(1e-12, 0.08) }, SECOND_RELEASE_ANCESTRIES),
    row("hba1c", "HbA1c", { chinese: s(0.5), indian: s(0.04), trans: s(0.3) }, SECOND_RELEASE_ANCESTRIES),
  ];

  it("heads each column with that release's name for it, in its order, with the pooled one marked", () => {
    mount(SECOND_RELEASE_ANCESTRIES, rows());
    expect(headers()).toEqual(["Phenotype", "Chinese", "Malay", "Indian", "Trans-ethnicpooled"]);
    const pooled = within(table()).getByText("pooled");
    expect(pooled).toHaveAttribute("title", "Pools Chinese, Malay and Indian");
    expect(table()).not.toHaveTextContent(/Bangladesh|Pakistan|Sri Lanka|All-mega/);
  });

  it("puts each p-value under the right name", () => {
    mount(SECOND_RELEASE_ANCESTRIES, rows());
    const bmi = within(table()).getAllByRole("row").find((r) => within(r).queryByRole("button", { name: "Body mass index" }))!;
    const cells = within(bmi).getAllByRole("cell").slice(1);
    // chinese 1e-9 significant, malay 0.2 not, indian none, trans 1e-12 significant.
    expect(cells[0]).toHaveTextContent(/significant/);
    expect(cells[1]).not.toHaveTextContent(/significant/);
    expect(cells[2]).toHaveTextContent("No result supplied for Indian");
    expect(cells[3]).toHaveTextContent(/significant/);
  });

  it("states the rule with the pooled stratum it has, counted from the release", () => {
    mount(SECOND_RELEASE_ANCESTRIES, rows());
    expect(document.body.textContent).toContain("Trans-ethnic pools the other three, so it is not an independent replication.");
  });

  it("offers a sort by each ancestry that has results, under its own name", () => {
    mount(SECOND_RELEASE_ANCESTRIES, [
      ...rows(),
      ...Array.from({ length: 13 }, (_, i) => row(`extra${i}`, `Extra ${i}`, { chinese: s(0.3) }, SECOND_RELEASE_ANCESTRIES)),
    ]);
    const options = within(screen.getByRole("combobox", { name: "Sort results" })).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual([
      "Strongest in any ancestry", "p-value in Chinese", "p-value in Malay", "p-value in Indian", "p-value in Trans-ethnic", "Largest effect", "Name A-Z",
    ]);
  });

  it("names the ancestries that supplied nothing, by that release's names", () => {
    mount(SECOND_RELEASE_ANCESTRIES, [row("bmi", "Body mass index", { chinese: s(0.3) }, SECOND_RELEASE_ANCESTRIES)]);
    expect(document.body.textContent).toContain("Malay, Indian and Trans-ethnic have no results for this variant");
  });
});

describe("a release with no pooled stratum, and only two ancestries", () => {
  const two: readonly AncestryInfo[] = [
    { id: "east", label: "East", color: "#0f8b8d", pooled: false },
    { id: "west", label: "West", color: "#8c564b", pooled: false },
  ];

  it("draws two columns, makes no claim about pooling, and offers no 'pooled' badge", () => {
    mount(two, [row("bmi", "Body mass index", { east: s(1e-9), west: s(0.2) }, two)]);
    expect(headers()).toEqual(["Phenotype", "East", "West"]);
    expect(screen.queryByText("pooled")).not.toBeInTheDocument();
    expect(document.body.textContent).toContain("Each ancestry is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it).");
    expect(document.body.textContent).not.toMatch(/pools the other|independent replication/);
  });
});

describe("the sample release, as before", () => {
  it("still reads All-mega pools the other three", () => {
    mount(SAMPLE_ANCESTRIES, [row("bmi", "Body mass index", { "all-mega": s(1e-9), bangladesh: s(0.2) }, SAMPLE_ANCESTRIES)]);
    expect(headers()).toEqual(["Phenotype", "All-mega" + "pooled", "Bangladesh", "Pakistan", "Sri Lanka"]);
    expect(document.body.textContent).toContain("All-mega pools the other three, so it is not an independent replication.");
  });
});

describe("a single-cohort release", () => {
  const cohort: readonly AncestryInfo[] = [
    { id: "all", label: "Study cohort", color: "#584199", pooled: false },
  ];

  function singleCohortRow(
    trait: string,
    label: string,
    category: string,
    stat: Partial<PhewasStat>,
  ): PhewasTraitRow {
    return {
      trait,
      trait_label: label,
      category,
      gene_name: null,
      consequence: null,
      num_ancestries_tested: stat.pval == null ? 0 : 1,
      stats: { all: { ...EMPTY, ...stat } },
    };
  }

  function singleCohortCatalog(): PhewasTraitRow[] {
    const categories = [
      "endocrine/metabolic",
      "digestive",
      "musculoskeletal",
      "circulatory system",
      "respiratory",
      "neoplasms",
    ];
    return [
      singleCohortRow("252.1", "Hyperparathyroidism", categories[0], {
        pval: 1e-10, beta: 1.2, se: 0.15, af: 0.23, num_cases: 1200, num_controls: 380000, num_samples: 381200,
      }),
      singleCohortRow("550.2", "Diaphragmatic hernia", categories[1], {
        pval: 1e-6, beta: -0.45, se: 0, af: 0.23, num_cases: 8400, num_controls: 372800, num_samples: 381200,
      }),
      ...Array.from({ length: 12 }, (_, index) =>
        singleCohortRow(
          `code_${index + 1}`,
          `Phenotype ${index + 1}`,
          categories[index % categories.length],
          {
            pval: 0.05 + index * 0.05,
            beta: index === 5 ? 2.5 : 0.05 + index * 0.01,
            se: index % 2 === 0 ? 0.04 : 0,
            af: 0.23,
            num_samples: 380000,
          },
        ),
      ),
    ];
  }

  it("adapts verdict, export note, search placeholder, sort options, legend, and full-width table copy for one cohort", async () => {
    const user = userEvent.setup();
    mount(cohort, singleCohortCatalog());

    expect(screen.getByRole("heading", { level: 2, name: "2 of 14 phenotypes are significant" })).toBeInTheDocument();
    expect(screen.getByText("Bonferroni threshold: 0.05 ÷ 14 phenotypes tested (p < 3.57e−3).")).toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "Search phenotypes" });
    expect(search).toHaveAttribute("placeholder", "Filter phenotypes…");

    const sort = screen.getByRole("combobox", { name: "Sort results" });
    expect(within(sort).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Strongest p-value",
      "Largest effect",
      "Name A-Z",
    ]);

    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByText(SINGLE_COHORT_EXPORT_NOTE)).toBeInTheDocument();
    await user.keyboard("{Escape}");

    expect(screen.getByText("β is shown in the source orientation on each phenotype’s own scale. — : value not supplied by the source.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Hatched: no results");

    expect(headers()).toEqual(["Phenotype", "↑P-value", "Effect (β)", "Cases / Controls", "Alt AF"]);
    expect(table()).toHaveAttribute("aria-rowcount", "15");

    // Clicking Effect (β) header sorts by largest |beta| and keeps select + aria-sort in sync
    const effectHeader = within(table()).getByRole("columnheader", { name: "Effect (β)" });
    await user.click(within(effectHeader).getByRole("button", { name: "Effect (β)" }));
    expect(effectHeader).toHaveAttribute("aria-sort", "descending");
    expect(sort).toHaveDisplayValue("Largest effect");
    const firstDataRow = within(table()).getAllByRole("row")[1];
    expect(within(firstDataRow).getByRole("button")).toHaveTextContent("Phenotype 6");

    // Clicking P-value header restores strongest p-value order
    const pHeader = within(table()).getByRole("columnheader", { name: "P-value" });
    await user.click(within(pHeader).getByRole("button", { name: "P-value" }));
    expect(pHeader).toHaveAttribute("aria-sort", "ascending");
    expect(sort).toHaveDisplayValue("Strongest p-value");
    expect(within(within(table()).getAllByRole("row")[1]).getByRole("button")).toHaveTextContent("Hyperparathyroidism");

    // SE 0.0000 never appears in table or mobile cards
    expect(document.body.textContent).not.toContain("SE 0.0000");

    // Clicking a landscape category legend chip filters the table and clicking again clears it
    const legend = screen.getByRole("group", { name: "Phenotype categories" });
    const digestiveChip = within(legend).getByRole("button", { name: /Digestive/ });
    expect(digestiveChip).toHaveAttribute("aria-pressed", "false");
    await user.click(digestiveChip);
    expect(digestiveChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveValue("digestive");
    expect(within(table()).getAllByRole("row")).toHaveLength(4); // header + 3 digestive rows
    await user.click(digestiveChip);
    expect(digestiveChip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveValue("");
    expect(within(table()).getAllByRole("row")).toHaveLength(15);
  });

  it("renders single-cohort mobile cards without repeating the cohort label on every card", () => {
    mount(cohort, singleCohortCatalog());
    const list = screen.getByRole("list", { name: "Association results" });
    const summaryContainer = list.parentElement!;
    expect(summaryContainer).toHaveTextContent("2 of 14 significant");
    expect(summaryContainer).toHaveTextContent("Alt AF 0.230");

    const items = within(list).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Hyperparathyroidism");
    expect(items[0]).toHaveTextContent("Endocrine/metabolic");
    expect(items[0]).toHaveTextContent("1,200 / 380,000");
    expect(items[0]).toHaveTextContent("(SE 0.1500)");
    expect(items[0].textContent).not.toContain("Study cohort");

    expect(items[1]).toHaveTextContent("Diaphragmatic hernia");
    expect(items[1]).toHaveTextContent("Digestive");
    expect(items[1].textContent).not.toContain("SE 0.0000");
    expect(items[1].textContent).not.toContain("Study cohort");
  });

  it("omits 'in Study cohort' from the nearest miss and passes axe checks with zero violations", async () => {
    const user = userEvent.setup();
    const quietRows = [
      singleCohortRow("a", "Alpha trait", "digestive", { pval: 0.04, beta: 0.1, se: 0.02, af: 0.2, num_samples: 1000 }),
      singleCohortRow("b", "Beta trait", "neoplasms", { pval: 0.5, beta: -0.2, se: 0, af: 0.2, num_samples: 1000 }),
    ];
    const { container, unmount } = mount(cohort, quietRows);

    expect(screen.getByRole("heading", { level: 2, name: "No phenotype passes the Bonferroni threshold" })).toBeInTheDocument();
    const closest = screen.getByText(/^Closest:/, { selector: "p" });
    expect(closest).toHaveTextContent(/^Closest: Alpha trait, p = /);
    expect(closest.textContent).not.toContain("Study cohort");

    // Selecting a row announces single-cohort status cleanly
    const live = document.querySelector<HTMLElement>("[role='status'][aria-live='polite'][aria-atomic='true']");
    await user.click(within(table()).getByRole("button", { name: "Beta trait" }));
    expect(live).toHaveTextContent("Selected Beta trait: not significant.");

    const quietResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(quietResult.violations).toEqual([]);
    unmount();

    const populated = mount(cohort, singleCohortCatalog());
    const populatedResult = await axe.run(populated.container, { rules: { "color-contrast": { enabled: false } } });
    expect(populatedResult.violations).toEqual([]);
  });
});
