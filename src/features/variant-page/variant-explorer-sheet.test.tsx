import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/**
 * The details sheet is the inspector below 1100px, and the rail beside the page from 1100px. These tests are about the
 * moments the other explorer tests do not reach: how it opens and closes with a real keyboard and pointer, what holds
 * focus while it is up, and what happens when the window crosses the breakpoint with it open or closed.
 */
vi.setConfig({ testTimeout: 20_000 });

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
const DESKTOP_QUERY = "(min-width: 1100px)";
const HEADER_ROWS = 3;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A matchMedia the test can move across the breakpoint, notifying whoever subscribed, as a browser does. */
function viewport(startsDesktop: boolean) {
  let desktop = startsDesktop;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === DESKTOP_QUERY && desktop; },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    resizeTo(toDesktop: boolean) {
      desktop = toDesktop;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

function mount(rows: PhewasTraitRow[] = smallRows()) {
  return render(<VariantExplorer payload={encodeVariantPayload(rows, SAMPLE_ANCESTRIES)} variantId="16:53767042:T:C" release={RELEASE} requested={{}} />);
}

const table = () => screen.getByRole("table", { name: "Association results" });
const inspector = () => screen.getByRole("complementary", { name: "Selected phenotype" });
const dataRows = () => within(table()).getAllByRole("row").slice(HEADER_ROWS);
const rowFor = (label: string) => dataRows().find((row) => within(row).getByRole("button").textContent === label)!;
const nameButton = (label: string) => within(rowFor(label)).getByRole("button");
const plot = () => screen.getByRole("region", { name: /Association landscape/ });
const closeButton = () => within(inspector()).getByRole("button", { name: "Close" });
const scrim = () => document.querySelector("div.fixed.inset-0");
const isOpen = () => inspector().getAttribute("data-open") === "true";

beforeEach(() => window.history.replaceState(null, "", "/variant/16%3A53767042%3AT%3AC"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("opening it from the plot with the keyboard", () => {
  it("leaves it open: Enter is not also delivered to the Close button it moves focus to", async () => {
    const user = userEvent.setup();
    mount();
    plot().focus();
    await user.keyboard("{Enter}");
    expect(isOpen()).toBe(true);
    expect(closeButton()).toHaveFocus();
  });
});

describe("giving focus back", () => {
  it("returns it to the row's own button when the click was on a part of the row that cannot take focus", async () => {
    const user = userEvent.setup();
    mount();
    // A p-value cell: clicking it leaves <body> focused, so there is nothing to remember from document.activeElement.
    await user.click(within(rowFor("LDL cholesterol")).getAllByRole("cell")[1]);
    expect(closeButton()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(nameButton("LDL cholesterol")).toHaveFocus();
  });

  it("returns it to the row's button where the browser does not focus anything on a click (Safari)", () => {
    mount();
    // fireEvent sends the click alone, with no mousedown to move focus, which is what such a browser does.
    fireEvent.click(rowFor("hdl"));
    expect(closeButton()).toHaveFocus();
    fireEvent.click(closeButton());
    expect(nameButton("hdl")).toHaveFocus();
  });

  it("returns it to the card that was tapped in the narrow-screen list", () => {
    mount();
    const card = within(screen.getByRole("list", { name: "Association results" })).getAllByRole("button")[2];
    fireEvent.click(card);
    expect(closeButton()).toHaveFocus();
    fireEvent.click(closeButton());
    expect(card).toHaveFocus();
  });

  it("returns it to the selected row when the one that opened the sheet has left the page", async () => {
    // Where layout exists, a row that is on screen has client rects; jsdom has none, so say so.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    const user = userEvent.setup();
    mount(syntheticRows(60));
    const first = within(dataRows()[0]).getByRole("button");
    await user.click(first);
    expect(isOpen()).toBe(true);
    // Pick a phenotype that is on the last page: the table turns to it and the opener row is unmounted.
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "Synthetic phenotype 59");
    await user.keyboard("{Enter}");
    expect(first.isConnected).toBe(false);
    await user.click(closeButton());
    const selected = within(table()).getByRole("button", { pressed: true });
    expect(selected.textContent).toBe("Synthetic phenotype 59");
    expect(selected).toHaveFocus();
  });
});

describe("keeping the reader inside it", () => {
  it("makes the page behind the sheet inert while it is up, and only then", async () => {
    const user = userEvent.setup();
    mount();
    expect(document.querySelector("[inert]")).toBeNull();
    await user.click(nameButton("hdl"));
    const behind = document.querySelector("[inert]");
    expect(behind).not.toBeNull();
    expect(behind!.contains(table())).toBe(true);
    expect(behind!.contains(inspector())).toBe(false);
    await user.keyboard("{Escape}");
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("sends Tab from the last control round to the first, and Shift+Tab from the first to the last", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    const controls = Array.from(inspector().querySelectorAll<HTMLElement>(FOCUSABLE));
    expect(controls.length).toBeGreaterThan(2);
    expect(controls[0]).toBe(closeButton());
    controls[controls.length - 1].focus();
    await user.tab();
    expect(controls[0]).toHaveFocus();
    await user.tab({ shift: true });
    expect(controls[controls.length - 1]).toHaveFocus();
  });

  it("lets Tab move between the controls in the middle as usual", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    const [, second] = Array.from(inspector().querySelectorAll<HTMLElement>(FOCUSABLE));
    closeButton().focus();
    await user.tab();
    expect(second).toHaveFocus();
  });
});

describe("crossing the 1100px breakpoint", () => {
  it("raises no sheet at desktop width, so none appears when the window later narrows", async () => {
    const screenSize = viewport(true);
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    expect(isOpen()).toBe(false);
    expect(scrim()).toBeNull();
    screenSize.resizeTo(false);
    expect(isOpen()).toBe(false);
    expect(scrim()).toBeNull();
  });

  it("dismisses an open sheet when the window widens, and does not bring it back when it narrows again", async () => {
    const screenSize = viewport(false);
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    expect(isOpen()).toBe(true);
    expect(scrim()).not.toBeNull();
    screenSize.resizeTo(true);
    expect(isOpen()).toBe(false);
    expect(scrim()).toBeNull();
    screenSize.resizeTo(false);
    expect(isOpen()).toBe(false);
  });

  it("does not pull focus out of the rail when the window widens under a reader who is working in it", async () => {
    const screenSize = viewport(false);
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    const finder = within(inspector()).getByRole("combobox", { name: "Find a phenotype" });
    finder.focus();
    screenSize.resizeTo(true);
    expect(finder).toHaveFocus();
  });

  it("gives focus back to the opener when the window widens while it is on Close, which leaves with the sheet", async () => {
    const screenSize = viewport(false);
    const user = userEvent.setup();
    mount();
    await user.click(nameButton("hdl"));
    expect(closeButton()).toHaveFocus();
    screenSize.resizeTo(true);
    expect(nameButton("hdl")).toHaveFocus();
  });

  it("stops listening when the page goes", () => {
    const unsubscribed = vi.fn();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: unsubscribed }));
    const { unmount } = mount();
    unmount();
    expect(unsubscribed).toHaveBeenCalledWith("change", expect.any(Function));
  });
});

describe("how it appears", () => {
  it("slides with `transform`, the property its transition animates, not with a translate utility, which it does not", () => {
    mount();
    const classes = inspector().className;
    expect(classes).toContain("[transform:translateY(104%)]");
    expect(classes).toContain("data-[open=true]:[transform:translateY(0)]");
    expect(classes).not.toMatch(/(^|\s)(data-\[open=true\]:)?translate-y-/);
  });

  it("does not animate at all for a reader who asks for reduced motion, open or closed", () => {
    mount();
    expect(inspector().className).toContain("motion-reduce:transition-none");
    expect(inspector().className).toContain("motion-reduce:data-[open=true]:transition-none");
  });

  it("exposes role='dialog' and aria-modal='true' only while the mobile sheet is open", async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(nameButton("hdl"));
    const dialog = screen.getByRole("dialog", { name: "Selected phenotype" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toContainElement(closeButton());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
