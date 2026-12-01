import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { makeRow, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/**
 * What the page says to a reader who cannot see it change, and how its finder behaves for one who cannot point:
 * the count of what is shown, which results are significant, and the combobox's keyboard and press handling.
 */
vi.setConfig({ testTimeout: 20_000 });

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
const HEADER_ROWS = 3;

function mount(rows: PhewasTraitRow[] = smallRows()) {
  return render(<VariantExplorer payload={encodeVariantPayload(rows, SAMPLE_ANCESTRIES)} variantId="16:53767042:T:C" release={RELEASE} requested={{}} />);
}

const table = () => screen.getByRole("table", { name: "Association results" });
const inspector = () => screen.getByRole("complementary", { name: "Selected phenotype" });
const dataRows = () => within(table()).getAllByRole("row").slice(HEADER_ROWS);
const rowFor = (label: string) => dataRows().find((row) => within(row).getByRole("button").textContent === label)!;
const cardsOf = () => within(screen.getByRole("list", { name: "Association results" })).getAllByRole("button");
const heading3 = () => within(inspector()).getByRole("heading", { level: 3 }).textContent;
/** The always-present region that says how many phenotypes the table holds: polite and atomic, with no role of its own. */
const resultsStatus = () => document.querySelector<HTMLElement>("[aria-live='polite'][aria-atomic='true']:not([role])")!;
const searchBox = () => screen.getByRole("searchbox", { name: "Search phenotypes" });
const finder = () => within(inspector()).getByRole("combobox", { name: "Find a phenotype" });

beforeEach(() => window.history.replaceState(null, "", "/variant/16%3A53767042%3AT%3AC"));
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("saying how many phenotypes are shown", () => {
  it("is a polite, atomic region of its own, so it speaks when its text changes and not when the page loads", () => {
    mount();
    expect(resultsStatus()).toBeInTheDocument();
    expect(resultsStatus().textContent).toBe("6 phenotypes shown.");
  });

  it("follows the search and the filters, down to none and to one", async () => {
    const user = userEvent.setup();
    mount(syntheticRows(60));
    expect(resultsStatus().textContent).toBe("60 phenotypes shown.");
    await user.type(searchBox(), "phenotype 5");
    const narrowed = resultsStatus().textContent!;
    expect(narrowed).toMatch(/^\d+ phenotypes shown\.$/);
    expect(narrowed).not.toBe("60 phenotypes shown.");
    await user.clear(searchBox());
    await user.type(searchBox(), "phenotype 59");
    expect(resultsStatus().textContent).toBe("1 phenotype shown.");
    await user.clear(searchBox());
    await user.type(searchBox(), "no such phenotype");
    expect(resultsStatus().textContent).toBe("0 phenotypes shown.");
  });

  it("names the sort when there is one, which a column header changes in no other way a screen reader hears", async () => {
    const user = userEvent.setup();
    mount();
    expect(resultsStatus().textContent).toBe("6 phenotypes shown.");
    await user.click(within(within(table()).getAllByRole("row")[0]).getByRole("button", { name: /Bangladesh/ }));
    expect(resultsStatus().textContent).toBe("6 phenotypes shown. Sorted by p-value in Bangladesh.");
    await user.click(within(within(table()).getAllByRole("row")[0]).getByRole("button", { name: /Bangladesh/ }));
    expect(resultsStatus().textContent).toBe("6 phenotypes shown.");
  });

  it("says the same thing again for a selection, so choosing a row is not announced twice", async () => {
    const user = userEvent.setup();
    mount();
    const before = resultsStatus().textContent;
    await user.click(rowFor("hdl"));
    expect(resultsStatus().textContent).toBe(before);
  });
});

describe("saying which results are significant", () => {
  it("speaks it in the matrix cell of a significant result, and only there", () => {
    mount();
    const cells = within(rowFor("Body mass index")).getAllByRole("cell");
    expect(cells[1].textContent).toContain("significant"); // All-mega, 1e-12 against 0.05 / 6
    const ldl = within(rowFor("LDL cholesterol")).getAllByRole("cell");
    expect(ldl[1].textContent).not.toContain("significant");
    // Bangladesh's 0.4 for HbA1c is a miss in a row that is significant elsewhere.
    const hba1c = within(rowFor("HbA1c")).getAllByRole("cell");
    expect(hba1c[1].textContent).toContain("significant"); // All-mega 0.004
    expect(hba1c[2].textContent).not.toContain("significant"); // Bangladesh 0.4
  });

  it("speaks it in the narrow-screen card, for the ancestry that passes", () => {
    mount();
    const bmi = cardsOf().find((card) => card.textContent!.startsWith("Body mass index"))!;
    expect(bmi.textContent).toContain("(significant)");
    const ldl = cardsOf().find((card) => card.textContent!.startsWith("LDL cholesterol"))!;
    expect(ldl.textContent).not.toContain("significant");
  });

  it("speaks it on the finder's options too", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "o"); // Body mass index, Body weight, hdl, LDL cholesterol, HbA1c...
    const options = within(screen.getByRole("listbox", { name: "Matching phenotypes" })).getAllByRole("option");
    const significant = options.filter((option) => option.textContent!.includes("significant"));
    expect(significant.length).toBeGreaterThan(0);
    expect(options.some((option) => /LDL cholesterol/.test(option.textContent!) && option.textContent!.includes("significant"))).toBe(false);
  });
});

describe("writing every exponent with a true minus", () => {
  it("shows no hyphen in an exponent anywhere in the matrix or the evidence card", () => {
    mount();
    const exponents = Array.from(document.querySelectorAll("[aria-hidden='true'] > span.relative")).map((node) => node.textContent);
    expect(exponents.length).toBeGreaterThan(0);
    for (const text of exponents) expect(text, "exponent").toMatch(/^[−+]\d+$/);
    expect(exponents).toContain("−12");
  });

  it("does so in the nearest-miss sentence too, which is only shown when nothing passes", () => {
    // 100 phenotypes: the threshold is 5e-4, and the best p-value, 1e-3, misses it.
    mount([makeRow("a", "C", { "all-mega": { pval: 1e-3, beta: 0.1, se: 0.02, af: 0.2, maf: 0.2 } }), makeRow("b", "C", { "all-mega": { pval: 0.2, beta: 0.1, se: 0.02, af: 0.2, maf: 0.2 } }), ...Array.from({ length: 98 }, (_, i) => makeRow(`n${i}`, "C", { "all-mega": { pval: 0.5, beta: 0.1, se: 0.02, af: 0.2, maf: 0.2 } }))]);
    const sentence = screen.getByText(/^Closest:/, { selector: "p" });
    const exponents = Array.from(sentence.querySelectorAll("[aria-hidden='true'] > span.relative")).map((node) => node.textContent);
    expect(exponents.length).toBe(2); // the p-value and the threshold
    for (const text of exponents) expect(text).toMatch(/^[−+]\d+$/);
  });
});

describe("the finder, for a reader who does not use a mouse", () => {
  it("opens a dismissed list on the option it was on, rather than moving on from it", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "o");
    await user.keyboard("{ArrowDown}"); // list is showing: moves to the second option
    expect(finder().getAttribute("aria-activedescendant")).toMatch(/-option-1$/);
    await user.keyboard("{Escape}"); // dismisses the list
    expect(finder()).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowDown}"); // the first press only opens it
    expect(finder()).toHaveAttribute("aria-expanded", "true");
    expect(finder().getAttribute("aria-activedescendant")).toMatch(/-option-1$/);
    await user.keyboard("{ArrowDown}"); // then it moves
    expect(finder().getAttribute("aria-activedescendant")).toMatch(/-option-2$/);
  });

  it("also reopens a dismissed list on ArrowUp", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "o");
    await user.keyboard("{ArrowDown}");
    const activeBefore = finder().getAttribute("aria-activedescendant");
    await user.keyboard("{Escape}");
    expect(finder()).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowUp}");
    expect(finder()).toHaveAttribute("aria-expanded", "true");
    expect(finder().getAttribute("aria-activedescendant")).toBe(activeBefore);
  });

  it("calls preventDefault and stops native immediate propagation on Escape while searching so a document listener cannot close the sheet", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "o");
    const stopImmediate = vi.fn();
    const docListener = vi.fn();
    document.addEventListener("keydown", docListener);
    try {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      const origStop = event.stopImmediatePropagation.bind(event);
      event.stopImmediatePropagation = () => {
        stopImmediate();
        origStop();
      };
      finder().dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(stopImmediate).toHaveBeenCalledTimes(1);
      expect(docListener).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", docListener);
    }
  });

  it("scrolls the option the arrow keys reach into view: aria-activedescendant moves no scroll position", async () => {
    // test/setup-vitest.ts gives every element a no-op scrollIntoView, so there is something to spy on.
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "o");
    scrollIntoView.mockClear();
    await user.keyboard("{ArrowDown}");
    const active = document.getElementById(finder().getAttribute("aria-activedescendant")!)!;
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(active);
  });

  it("picks an option from a bare click, which is all a switch or a screen reader may send", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "hdl");
    const option = within(screen.getByRole("listbox", { name: "Matching phenotypes" })).getAllByRole("option")[0];
    fireEvent.click(option);
    expect(heading3()).toBe("hdl");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("still picks from a mouse press, once, without taking focus from the input", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "hdl");
    const option = within(screen.getByRole("listbox", { name: "Matching phenotypes" })).getAllByRole("option")[0];
    await user.click(option);
    expect(heading3()).toBe("hdl");
    expect(finder()).toHaveValue("");
  });

  it("defers selection until click so pointer users can cancel by moving off before releasing (WCAG 2.5.2)", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "hdl");
    const option = within(screen.getByRole("listbox", { name: "Matching phenotypes" })).getAllByRole("option")[0];
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    option.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    // Selection has not fired yet and the listbox remains open with focus on the input.
    expect(heading3()).toBe("Body mass index");
    expect(screen.getByRole("listbox", { name: "Matching phenotypes" })).toBeInTheDocument();
    expect(finder()).toHaveFocus();
    fireEvent.click(option);
    expect(heading3()).toBe("hdl");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
