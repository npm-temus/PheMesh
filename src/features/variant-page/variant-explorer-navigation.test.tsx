import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { makeRow, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import { parsePhewasRequestedState } from "@/features/visualizations-next/phewas/state";
import { startNavigationFeedback, stopNavigationFeedback } from "@/lib/navigation-feedback";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/* Several tests wait on the explorer's 250 ms poll and one drives a 60-row table through user-event: the slowest take
   a second or more on an idle machine, so the default 5 s is not enough when the whole suite runs at once. */
vi.setConfig({ testTimeout: 20_000 });

/**
 * Next patches `history.replaceState` to dispatch ACTION_RESTORE, and the router
 * discards a navigation that is pending when one arrives. So if the reader clicks a
 * link ("Open phenotype page") and then touches the plot while the next page is
 * still rendering, mirroring the selection into the URL would silently cancel the
 * navigation. The explorer must hold off while the app's own pending-navigation
 * flag is set.
 *
 * What it writes is the focus and nothing else: the page has one view, so `ancestry`
 * and `mode` mean nothing on it and are never produced.
 */

const VARIANT_ID = "16:53767042:T:C";
const VARIANT_PATH = `/variant/${encodeURIComponent(VARIANT_ID)}`;
/** The explorer polls every 250 ms while a navigation is pending; this is comfortably more than two polls. */
const SEVERAL_POLLS_MS = 700;

function mount(rows: PhewasTraitRow[] = smallRows(), requested: PhewasRequestedState = {}) {
  return render(
    <VariantExplorer
      payload={encodeVariantPayload(rows, SAMPLE_ANCESTRIES)}
      variantId={VARIANT_ID}
      release={{ releaseId: "rel", sourceVersion: null }}
      requested={requested}
    />,
  );
}

const table = () => screen.getByRole("table", { name: "Association results" });
const dataRows = () => within(table()).getAllByRole("row").slice(3);
const rowFor = (label: string) => dataRows().find((row) => within(row).getByRole("button").textContent === label)!;
const inspector = () => screen.getByRole("complementary", { name: "Selected phenotype" });
const heading3 = () => within(inspector()).getByRole("heading", { level: 3 }).textContent;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hrefsWritten = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[2]));

beforeEach(() => {
  window.history.replaceState(null, "", VARIANT_PATH);
});
afterEach(() => {
  stopNavigationFeedback();
  window.history.replaceState(null, "", "/");
});

describe("mirroring the selection into the URL", () => {
  it("writes the URL straight away when no navigation is in flight", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    await user.click(rowFor("hdl"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual([null, "", `${VARIANT_PATH}?focus=hdl`]);
  });

  it("replaces the history entry instead of pushing one, so the back button is not trapped on this page", async () => {
    const user = userEvent.setup();
    mount();
    const push = vi.spyOn(window.history, "pushState");
    const length = window.history.length;
    await user.click(rowFor("hdl"));
    await user.click(rowFor("HbA1c"));
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
  });

  it("writes the focus and nothing else", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol"));
    expect(window.location.pathname).toBe(VARIANT_PATH);
    expect(window.location.search).toBe("?focus=ldl");
    expect(window.location.hash).toBe("");
  });

  it("drops ancestry and mode from a link written by the earlier version of the page as soon as it writes", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", `${VARIANT_PATH}?ancestry=pakistan&mode=compare&focus=hdl`);
    mount(smallRows(), parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")));
    const spy = vi.spyOn(window.history, "replaceState");
    expect(spy).not.toHaveBeenCalled();
    await user.click(rowFor("HbA1c"));
    expect(hrefsWritten(spy)).toEqual([`${VARIANT_PATH}?focus=hba1c`]);
    expect(window.location.search).toBe("?focus=hba1c");
  });

  it("encodes a phenotype code that is not URL-safe, and reads back as the same code", async () => {
    const user = userEvent.setup();
    mount([
      makeRow("a b/c", "Cat", { "all-mega": { pval: 1e-9, beta: 0.1, se: 0.01, af: 0.2, maf: 0.2 } }, "Odd code"),
      makeRow("plain", "Cat", { "all-mega": { pval: 0.5, beta: 0.1, se: 0.01, af: 0.2, maf: 0.2 } }, "Plain trait"),
    ]);
    await user.click(rowFor("Plain trait"));
    await user.click(rowFor("Odd code"));
    expect(window.location.pathname).toBe(VARIANT_PATH);
    expect(new URLSearchParams(window.location.search).get("focus")).toBe("a b/c");
    expect(window.location.search).not.toContain(" ");
    expect(window.location.search).not.toContain("/");
  });

  it("does not write before the reader has done anything", () => {
    const spy = vi.spyOn(window.history, "replaceState");
    mount();
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not write for a requested phenotype either: the URL already says it", () => {
    window.history.replaceState(null, "", `${VARIANT_PATH}?focus=hdl`);
    const spy = vi.spyOn(window.history, "replaceState");
    mount(smallRows(), { focus: "hdl" });
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?focus=hdl");
  });

  it("does not rewrite the URL when the reader chooses what is already selected", async () => {
    const user = userEvent.setup();
    mount(smallRows(), { focus: "hdl" });
    const spy = vi.spyOn(window.history, "replaceState");
    await user.click(rowFor("hdl"));
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(spy).not.toHaveBeenCalled();
  });

  it("writes once for each change of selection, however it was made", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    await user.click(rowFor("LDL cholesterol")); // the table
    fireEvent.keyDown(screen.getByRole("region", { name: /Association landscape/ }), { key: "Home" }); // the plot, by keyboard
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "hdl"); // the finder
    await user.keyboard("{Enter}");
    await user.click(within(screen.getByRole("list", { name: "Association results" })).getAllByRole("button")[1]); // a card
    expect(hrefsWritten(spy)).toEqual([
      `${VARIANT_PATH}?focus=ldl`,
      `${VARIANT_PATH}?focus=bmi`,
      `${VARIANT_PATH}?focus=hdl`,
      `${VARIANT_PATH}?focus=weight`,
    ]);
  });

  it("does not write for anything that leaves the selection alone: searching, sorting, filtering, paging, the sheet, the notes, the plot", async () => {
    const user = userEvent.setup();
    mount(syntheticRows(60));
    const spy = vi.spyOn(window.history, "replaceState");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await user.click(screen.getByRole("button", { name: "First" }));
    await user.click(screen.getByRole("button", { name: /Significant only/ }));
    await user.click(screen.getByRole("button", { name: /Significant only/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort results" }), "Name A-Z");
    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), "Category 3");
    await user.type(screen.getByRole("searchbox", { name: "Search phenotypes" }), "synthetic");
    await user.click(screen.getByRole("button", { name: "Clear all filters" }));
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    await user.click(screen.getByRole("button", { name: "Show landscape plot" }));
    fireEvent.keyDown(screen.getByRole("region", { name: /Association landscape/ }), { key: "Enter" }); // opens the sheet
    expect(inspector()).toHaveAttribute("data-open", "true");
    await user.keyboard("{Escape}");
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });
});

describe("while a router navigation is pending", () => {
  it("does NOT touch history, so it cannot cancel the navigation", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback(); // the reader just clicked a link
    await user.click(rowFor("hdl"));
    await user.click(rowFor("HbA1c"));
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
    // The on-page selection still works: only the URL waits.
    expect(heading3()).toBe("HbA1c");
    expect(inspector()).toHaveAttribute("data-open", "true");
  });

  it("holds off for as long as the navigation is pending, however many times it checks", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    await wait(SEVERAL_POLLS_MS);
    expect(spy).not.toHaveBeenCalled();
  });

  it("also holds off for a selection made with the plot's keys or the finder", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    fireEvent.keyDown(screen.getByRole("region", { name: /Association landscape/ }), { key: "End" });
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "ldl");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("LDL cholesterol");
    expect(spy).not.toHaveBeenCalled();
  });

  it("catches up once the navigation has been abandoned, writing only the final state", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    await user.click(rowFor("HbA1c"));
    expect(spy).not.toHaveBeenCalled();
    stopNavigationFeedback();
    await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 5000 });
    expect(hrefsWritten(spy)).toEqual([`${VARIANT_PATH}?focus=hba1c`]); // one write, not one per selection
    expect(window.location.search).toBe("?focus=hba1c");
  });

  it("stops checking once it has caught up, rather than polling for the life of the page", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    stopNavigationFeedback();
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1), { timeout: 5000 });
    await wait(SEVERAL_POLLS_MS);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("writes the newest selection when the reader keeps choosing after the navigation ends", async () => {
    const user = userEvent.setup();
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    stopNavigationFeedback();
    await user.click(rowFor("Body weight")); // before the next poll
    await waitFor(() => expect(window.location.search).toBe("?focus=weight"), { timeout: 5000 });
    expect(hrefsWritten(spy).at(-1)).toBe(`${VARIANT_PATH}?focus=weight`);
  });

  it("writes nothing once the page is gone, which is what a committed navigation looks like", async () => {
    const user = userEvent.setup();
    const { unmount } = mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    unmount(); // the navigation committed
    stopNavigationFeedback();
    await wait(SEVERAL_POLLS_MS);
    expect(spy).not.toHaveBeenCalled();
  });

  it("writes nothing for a navigation that came and went with no selection in it", async () => {
    mount();
    const spy = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    stopNavigationFeedback();
    await wait(SEVERAL_POLLS_MS);
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not set aria-busy on document.body while announcing navigation transitions", () => {
    const status = document.createElement("span");
    status.id = "navigation-status";
    document.body.append(status);
    try {
      startNavigationFeedback();
      expect(document.body).not.toHaveAttribute("aria-busy");
      expect(status.textContent).toBe("Loading page…");
      stopNavigationFeedback("Page loaded");
      expect(document.body).not.toHaveAttribute("aria-busy");
      expect(status.textContent).toBe("Page loaded");
    } finally {
      status.remove();
    }
  });
});
