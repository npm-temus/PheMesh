import axe from "axe-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import type { RegionRow } from "@/features/regional-page/contracts";
import { orderedIndices, pageOf, type PageSize, type TableOrder } from "@/features/regional-page/model";
import { RegionTable } from "@/features/regional-page/region-table";

const makeRow = (
  pos: number,
  p: number,
  opts: Partial<{
    ref: string;
    alt: string;
    beta: number | null;
    se: number | null;
    af: number | null;
    gene: string | null;
    rsid: string | null;
  }> = {},
): RegionRow => [
  pos,
  opts.ref ?? "A",
  opts.alt ?? "G",
  p,
  opts.beta !== undefined ? opts.beta : 0.12,
  opts.se !== undefined ? opts.se : 0.02,
  opts.af !== undefined ? opts.af : 0.25,
  opts.gene !== undefined ? opts.gene : "HBB",
  opts.rsid !== undefined ? opts.rsid : `rs${pos}`,
];

const sampleRows: RegionRow[] = [
  makeRow(31_338_643, 0, { ref: "G", alt: "A", beta: 0.65, se: 0, af: 0.12, gene: "HLA-B", rsid: "rs1050450" }),
  makeRow(31_340_100, 1e-12, { ref: "C", alt: "T", beta: -0.95, se: 0.04, af: 0.48, gene: "MICA", rsid: "rs2596542" }),
  makeRow(31_345_000, 2e-6, { ref: "A", alt: "T", beta: 0.18, se: 0.03, af: 0.02, gene: "HLA-C", rsid: "rs777000" }),
  makeRow(31_350_200, 0.34, { ref: "T", alt: "C", beta: null, se: null, af: null, gene: null, rsid: null }),
];

const sampleLd = new Map<string, number>([
  ["31340100:C:T", 0.88],
  ["31345000:A:T", 0.31],
]);

type MountOptions = Partial<{
  rows: readonly RegionRow[];
  chrom: string;
  windowText: string;
  ld: ReadonlyMap<string, number> | null;
  ldActive: boolean;
  failed: boolean;
  referenceKey: string | null;
  selectedKey: string | null;
  order: TableOrder;
  page: number;
  pageSize: PageSize;
  exportsEnabled: boolean;
  onOrderChange: (order: TableOrder) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSize) => void;
  onSelect: (index: number) => void;
}>;

function mountTable(options: MountOptions = {}) {
  const rows = options.rows ?? sampleRows;
  const order = options.order ?? "p";
  const pageSize = options.pageSize ?? 10;
  const ordered = orderedIndices(rows, order);
  const paged = pageOf(ordered, options.page ?? 1, pageSize);
  const onOrderChange = options.onOrderChange ?? vi.fn();
  const onPageChange = options.onPageChange ?? vi.fn();
  const onPageSizeChange = options.onPageSizeChange ?? vi.fn();
  const onSelect = options.onSelect ?? vi.fn();
  const failed = options.failed ?? false;

  const view = render(
    <ExportsEnabledProvider enabled={options.exportsEnabled ?? true}>
      <RegionTable
        rows={rows}
        windowText={options.windowText ?? "chr6:31.30-31.40 Mb"}
        chrom={options.chrom ?? "6"}
        trait="t1d"
        ancestry="eur"
        ld={options.ld !== undefined ? options.ld : sampleLd}
        ldActive={options.ldActive ?? true}
        failed={failed}
        referenceKey={options.referenceKey !== undefined ? options.referenceKey : "31338643:G:A"}
        selectedKey={options.selectedKey ?? null}
        order={order}
        page={paged.page}
        pageSize={pageSize}
        indices={paged.rows}
        total={ordered.length}
        pages={paged.pages}
        start={paged.start}
        onOrderChange={onOrderChange}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        onSelect={onSelect}
      />
    </ExportsEnabledProvider>,
  );

  return { ...view, onOrderChange, onPageChange, onPageSizeChange, onSelect };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RegionTable", () => {
  it("renders compact pin buttons in the Plot column, preserves aria-pressed and data-selected, and keeps LD ref pill & purple diamond", () => {
    const onSelect = vi.fn();
    mountTable({ selectedKey: "31340100:C:T", onSelect });

    // Caption immediately follows #region-table-heading.
    const caption = document.querySelector("#region-table-heading")!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim();
    expect(caption).toBe("Every variant this series tested in chr6:31.30-31.40 Mb, 4 in all. Select a row to mark it on the plot.");

    const table = screen.getByRole("table", { name: "Variants in chr6:31.30-31.40 Mb" });
    const markButtons = within(table).getAllByRole("button", { name: /^Mark on plot:/ });
    expect(markButtons).toHaveLength(4);
    // Compact icon button instead of stacked "Mark on plot" text inside column 1.
    expect(within(table).queryByText("Mark on plot")).toBeNull();

    // Row 0 is the LD reference: compact LD ref pill in column 1 and purple rotated diamond in r² cell.
    expect(within(table).getByText("LD ref")).toBeInTheDocument();
    const refR2 = within(table).getByText("1.000");
    const swatch = refR2.querySelector("span[aria-hidden='true']") as HTMLElement;
    expect(swatch.style.transform).toContain("rotate(45deg)");
    expect(swatch.style.background).toBe("rgb(150, 50, 184)");

    // Selected row reflects aria-pressed and data-selected (without aria-selected).
    const selectedBtn = within(table).getByRole("button", { name: "Mark on plot: 6:31,340,100 C/T" });
    expect(selectedBtn).toHaveAttribute("aria-pressed", "true");
    expect(selectedBtn).toHaveAttribute("title", "Marked on plot");
    expect(selectedBtn.closest("tr")).toHaveAttribute("data-selected", "true");
    for (const tr of Array.from(table.querySelectorAll("tbody tr"))) {
      expect(tr).not.toHaveAttribute("aria-selected");
    }

    // Clicking the pin button selects once without double-firing from tr onClick.
    fireEvent.click(markButtons[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it("filters rows by rsID, gene, position, and variantId, supports Clear filter and Clear filters empty state", () => {
    mountTable();
    const input = screen.getByRole("textbox", { name: "Filter variants" });
    const table = screen.getByRole("table");

    // Initial top summary badge.
    expect(screen.getAllByText("Rows 1-4 of 4").length).toBeGreaterThanOrEqual(1);

    // Filter by gene.
    fireEvent.change(input, { target: { value: "hla" } });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(screen.getByText("1-2 of 2 matching")).toBeInTheDocument();

    // Filter by rsID.
    fireEvent.change(input, { target: { value: "rs2596542" } });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(within(table).getByText("6:31,340,100 C/T")).toBeInTheDocument();

    // Clear filter button inside the search field restores all rows.
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(input).toHaveValue("");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(4);

    // Non-matching filter shows empty-filter state distinct from empty-window state.
    fireEvent.change(input, { target: { value: "NOT_A_GENE" } });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(0);
    expect(screen.getByText("No variants match your filter.")).toBeInTheDocument();
    expect(screen.queryByText("No variants were tested in this window.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(table.querySelectorAll("tbody tr")).toHaveLength(4);
  });

  it("toggles genome-wide significance filter (p ≤ 5×10⁻⁸) with live count and hides when total is 0", () => {
    const first = mountTable();
    const sigButton = screen.getByRole("button", { name: /p ≤ 5×10⁻⁸ \(2\)/ });
    expect(sigButton).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(sigButton);
    expect(sigButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(2);
    expect(screen.getByText("1-2 of 2 matching")).toBeInTheDocument();

    fireEvent.click(sigButton);
    expect(sigButton).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(4);

    first.unmount();
    mountTable({ rows: [] });
    expect(screen.queryByRole("button", { name: /p ≤ 5×10⁻⁸/ })).toBeNull();
    expect(screen.getByText("No variants were tested in this window.")).toBeInTheDocument();
  });

  it("supports clickable column header sorting with aria-sort, delegates P-value/Variant to onOrderChange, and resets on dropdown selection", () => {
    const onOrderChange = vi.fn();
    mountTable({ onOrderChange });
    const table = screen.getByRole("table");
    const rowLabels = () =>
      Array.from(table.querySelectorAll("tbody tr td:first-child a")).map((a) => a.textContent);

    // Default sort is P-value ascending.
    const pHeader = within(table).getByRole("columnheader", { name: "P-value" });
    expect(pHeader).toHaveAttribute("aria-sort", "ascending");
    expect(within(pHeader).getByRole("button")).not.toHaveAttribute("aria-sort");

    // Clicking Variant header delegates to parent onOrderChange("position").
    fireEvent.click(within(table).getByRole("button", { name: "Variant" }));
    expect(onOrderChange).toHaveBeenCalledWith("position");

    // Clicking Effect (SE) sorts locally by |β| descending (null last), then ascending on second click.
    const effectHeader = within(table).getByRole("columnheader", { name: "Effect (SE)" });
    const effectBtn = within(effectHeader).getByRole("button", { name: "Effect (SE)" });
    expect(effectBtn).toHaveAttribute("title", "Effect size (β) and standard error per alt allele");
    expect(within(table).getByRole("button", { name: "AF" })).toHaveAttribute("title", "Effect / alternate allele frequency");

    fireEvent.click(effectBtn);
    expect(effectHeader).toHaveAttribute("aria-sort", "descending");
    expect(rowLabels()).toEqual([
      "6:31,340,100 C/T", // |-0.95|
      "6:31,338,643 G/A", // |0.65|
      "6:31,345,000 A/T", // |0.18|
      "6:31,350,200 T/C", // null last
    ]);

    fireEvent.click(effectBtn);
    expect(effectHeader).toHaveAttribute("aria-sort", "ascending");
    expect(rowLabels()).toEqual([
      "6:31,345,000 A/T", // |0.18|
      "6:31,338,643 G/A", // |0.65|
      "6:31,340,100 C/T", // |-0.95|
      "6:31,350,200 T/C", // null STILL last
    ]);

    // Clicking AF sorts locally descending.
    const afHeader = within(table).getByRole("columnheader", { name: "AF" });
    fireEvent.click(within(afHeader).getByRole("button", { name: "AF" }));
    expect(afHeader).toHaveAttribute("aria-sort", "descending");
    expect(rowLabels()[0]).toBe("6:31,340,100 C/T"); // AF 0.48

    // Clicking r² sorts locally descending (reference = 1.0 first, unmapped last).
    const r2Header = within(table).getByRole("columnheader", { name: "r²" });
    fireEvent.click(within(r2Header).getByRole("button", { name: "r²" }));
    expect(r2Header).toHaveAttribute("aria-sort", "descending");
    expect(rowLabels()).toEqual([
      "6:31,338,643 G/A", // 1.000
      "6:31,340,100 C/T", // 0.880
      "6:31,345,000 A/T", // 0.310
      "6:31,350,200 T/C", // unmapped last
    ]);

    // Picking Strongest first from Sort variants dropdown clears the local override and delegates.
    onOrderChange.mockClear();
    const sortSelect = screen.getByRole("combobox", { name: "Sort variants" });
    fireEvent.change(sortSelect, { target: { value: "p" } });
    expect(onOrderChange).toHaveBeenCalledWith("p");
    expect(pHeader).toHaveAttribute("aria-sort", "ascending");
  });

  it("paginates locally when filtered, supports 100 rows per page, and preserves focus on aria-disabled pagination bounds", () => {
    const many = Array.from({ length: 15 }, (_, index) =>
      makeRow(1_000_000 + index * 100, index < 12 ? 1e-10 : 0.2, { gene: "HLA-A", rsid: `rs${index}` }),
    );
    const onPageSizeChange = vi.fn();
    mountTable({ rows: many, onPageSizeChange, ldActive: false, ld: null, referenceKey: null });

    // Supports selecting 100 rows per page.
    const rowsSelect = screen.getByRole("combobox", { name: "Rows per page" });
    expect(within(rowsSelect).getByRole("option", { name: "100" })).toBeInTheDocument();
    fireEvent.change(rowsSelect, { target: { value: "100" } });
    expect(onPageSizeChange).toHaveBeenCalledWith(100);

    // Activate significance filter -> 12 matching rows -> 2 local pages of 10.
    fireEvent.click(screen.getByRole("button", { name: /p ≤ 5×10⁻⁸ \(12\)/ }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByText("1-10 of 12 matching")).toBeInTheDocument();

    const next = screen.getByRole("button", { name: "Next page" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("11-12 of 12 matching")).toBeInTheDocument();
    expect(next).toHaveAttribute("aria-disabled", "true");
    expect(next).not.toBeDisabled();
    expect(document.activeElement).toBe(next);
  });

  it("annotates underflowed SE = 0 with (—*) and displays the footnote only when an underflowed row is shown", () => {
    mountTable();
    const underflowCell = screen.getByText("(—*)");
    expect(underflowCell).toHaveAttribute(
      "title",
      "SE is omitted (—) because the source reports 0 when the p-value underflows (< 10⁻³⁰⁰)",
    );
    expect(
      screen.getByText(
        "* SE is omitted (—) because the source reports 0 when the p-value underflows floating-point precision (< 10⁻³⁰⁰).",
      ),
    ).toBeInTheDocument();

    // Filtering out the underflowed row removes the footnote.
    fireEvent.change(screen.getByRole("textbox", { name: "Filter variants" }), { target: { value: "MICA" } });
    expect(screen.queryByText("(—*)")).toBeNull();
    expect(screen.queryByText(/SE is omitted \(—\) because the source reports 0/)).toBeNull();
  });

  it("annotates underflowed SE when normalized to null (se: null, beta: 2.2, p: 0) and omits marker when beta is null or se > 0", () => {
    const first = mountTable({
      rows: [makeRow(31_321_100, 0, { ref: "T", alt: "C", beta: 2.2, se: null, af: 0.14, gene: "HLA-B", rsid: "rs123" })],
      ldActive: false,
      ld: null,
      referenceKey: null,
    });
    expect(screen.getByText("(—*)")).toHaveAttribute(
      "title",
      "SE is omitted (—) because the source reports 0 when the p-value underflows (< 10⁻³⁰⁰)",
    );
    expect(
      screen.getByText(
        "* SE is omitted (—) because the source reports 0 when the p-value underflows floating-point precision (< 10⁻³⁰⁰).",
      ),
    ).toBeInTheDocument();
    first.unmount();

    // Missing beta with se: null at p = 0 should NOT be flagged as underflowed SE.
    mountTable({
      rows: [
        makeRow(1000, 0, { beta: null, se: null, gene: "HBB", rsid: "rs1" }),
        makeRow(2000, 0, { beta: 1.5, se: 0.05, gene: "HBB", rsid: "rs2" }),
      ],
      ldActive: false,
      ld: null,
      referenceKey: null,
    });
    expect(screen.queryByText("(—*)")).toBeNull();
    expect(screen.queryByText(/SE is omitted \(—\) because the source reports 0/)).toBeNull();
  });

  it("does not flag SE = 0 as underflow when p-value is normal", () => {
    mountTable({
      rows: [makeRow(1000, 1e-4, { beta: 0.2, se: 0, gene: "HBB", rsid: "rs1" })],
      ldActive: false,
      ld: null,
      referenceKey: null,
    });
    expect(screen.getByText("(—)")).toBeInTheDocument();
    expect(screen.queryByText("(—*)")).toBeNull();
    expect(screen.queryByText(/SE is omitted \(—\) because the source reports 0/)).toBeNull();
  });

  it("exports currently filtered and sorted rows as RFC-4180 CSV and hides Export CSV when exports are disabled", async () => {
    let capturedBlob: Blob | null = null;
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      capturedBlob = blob as Blob;
      return "blob:mock-csv";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const first = mountTable({ exportsEnabled: true });
    // Filter to significant variants only (2 rows) and sort by |beta| descending.
    fireEvent.click(screen.getByRole("button", { name: /p ≤ 5×10⁻⁸ \(2\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Effect (SE)" }));
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(capturedBlob).not.toBeNull();
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob!);
    });
    expect(csvText).toBe(
      [
        "chrom,pos,ref,alt,rsid,nearest_gene,pval,beta,se,af,r2",
        "6,31340100,C,T,rs2596542,MICA,1e-12,-0.95,0.04,0.48,0.88",
        "6,31338643,G,A,rs1050450,HLA-B,0,0.65,0,0.12,1",
        "",
      ].join("\r\n"),
    );

    first.unmount();

    // Hidden when ExportsEnabledProvider enabled={false}.
    mountTable({ exportsEnabled: false });
    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull();
  });

  it("renders failed state caption and hides export and significance controls", () => {
    mountTable({ rows: [], failed: true });
    const caption = document.querySelector("#region-table-heading")!.nextElementSibling!.textContent!.trim();
    expect(caption).toBe("The variants of this window could not be loaded.");
    expect(screen.getAllByText("The variants of this window could not be loaded.")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull();
    expect(screen.queryByRole("button", { name: /p ≤ 5×10⁻⁸/ })).toBeNull();
  });

  it("has zero axe-core accessibility violations in default and filtered/sorted states", async () => {
    const { container } = mountTable({ selectedKey: "31340100:C:T" });
    const defaultResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(defaultResult.violations).toEqual([]);

    fireEvent.change(screen.getByRole("textbox", { name: "Filter variants" }), { target: { value: "HLA" } });
    fireEvent.click(screen.getByRole("button", { name: /p ≤ 5×10⁻⁸/ }));
    fireEvent.click(screen.getByRole("button", { name: "Effect (SE)" }));
    const filteredResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(filteredResult.violations).toEqual([]);
  });
});
