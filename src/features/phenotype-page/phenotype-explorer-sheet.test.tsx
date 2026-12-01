import axe from "axe-core";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhenotypeExplorer } from "@/features/phenotype-page/phenotype-explorer";
import { LOCI, strata } from "@/features/phenotype-page/test-fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/pheno/t",
  useSearchParams: () => new URLSearchParams(),
}));

const DESKTOP_QUERY = "(min-width: 1100px)";
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function viewport(initial: boolean) {
  let desktop = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === DESKTOP_QUERY && desktop; },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) => {
    desktop = next;
    act(() => listeners.forEach((listener) => listener()));
  };
}

function explorer(loci = LOCI) {
  return <PhenotypeExplorer trait="t" traitLabel="Trait" ancestry="all-mega" strata={strata()} loci={loci} cap={200}
    result={{ status: "empty", code: "no_matching_variants", metadata: null }} initialFocus={null} releaseId="release-test"
    candidateProvenance={{ snapshotId: "snapshot-test", releaseKind: "live_fingerprint", sources: [] }}
    about={<button>About control</button>} />;
}
const inspector = () => screen.getByRole("complementary", { name: "Selected locus" });
const close = () => within(inspector()).getByRole("button", { name: "Close" });
const rows = () => within(screen.getByRole("table", { name: "Candidate loci" })).getAllByRole("row").slice(1);
const rowButton = (row: HTMLElement) => within(row).getByRole("button", { name: /^Inspect / });
const mobileCard = (pattern: RegExp) =>
  screen.getAllByRole("button", { name: pattern }).find((btn) => !btn.getAttribute("aria-label")?.startsWith("Inspect "))!;
const scrim = () => document.querySelector<HTMLElement>("div.fixed.inset-0");

afterEach(() => vi.unstubAllGlobals());

describe("the phenotype inspector sheet", () => {
  it("opens from a row cell and restores the row's focus on Escape", async () => {
    const user = userEvent.setup();
    render(explorer());
    const row = rows()[1];
    fireEvent.click(within(row).getAllByRole("cell")[2]);
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(close()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(rowButton(row)).toHaveFocus();
  });

  it("restores the tapped mobile card on Close and backdrop dismissal", () => {
    render(explorer());
    const card = mobileCard(/16:52,927,104 C\/G/);
    fireEvent.click(card);
    expect(close()).toHaveFocus();
    fireEvent.click(close());
    expect(card).toHaveFocus();
    fireEvent.click(card);
    fireEvent.click(scrim()!);
    expect(card).toHaveFocus();
  });

  it("makes the background inert and contains forward and reverse Tab inside the sheet", async () => {
    const user = userEvent.setup();
    render(explorer());
    fireEvent.click(rows()[0]);
    const background = screen.getByRole("button", { name: "About control" }).closest("[inert]");
    expect(background).toContainElement(screen.getByRole("button", { name: "About control" }));
    expect(background).not.toContainElement(inspector());
    expect(screen.getByRole("button", { name: "Copy current view" }).closest("[inert]")).not.toBeNull();
    const controls = Array.from(inspector().querySelectorAll<HTMLElement>(FOCUSABLE));
    controls.at(-1)!.focus();
    await user.tab();
    expect(close()).toHaveFocus();
    await user.tab({ shift: true });
    expect(controls.at(-1)).toHaveFocus();
    fireEvent.click(close());
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("restores the current visible locus if its original opener was removed", () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    const { rerender } = render(explorer());
    const original = rows()[1];
    fireEvent.click(original);
    rerender(explorer([LOCI[0], LOCI[2]]));
    expect(original.isConnected).toBe(false);
    fireEvent.click(close());
    expect(rowButton(rows()[0])).toHaveFocus();
  });

  it("does not open a sheet for desktop selections or when the window later narrows", () => {
    const resize = viewport(true);
    render(explorer());
    fireEvent.click(rows()[1]);
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(scrim()).toBeNull();
    resize(false);
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(scrim()).toBeNull();
  });

  it("dismisses the sheet on widening, restores its opener, and keeps it closed on narrowing", () => {
    const resize = viewport(false);
    render(explorer());
    const row = rows()[1];
    fireEvent.click(row);
    expect(close()).toHaveFocus();
    resize(true);
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(rowButton(row)).toHaveFocus();
    resize(false);
    expect(scrim()).toBeNull();
  });

  it("preserves focus in the rail when widening while a reader is using its links", () => {
    const resize = viewport(false);
    render(explorer());
    fireEvent.click(rows()[1]);
    const link = within(inspector()).getAllByRole("link")[0];
    link.focus();
    resize(true);
    expect(link).toHaveFocus();
    expect(inspector()).toHaveAttribute("data-open", "false");
  });

  it("uses the visible selected row if widening has hidden the mobile opener", () => {
    const resize = viewport(false);
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    render(explorer());
    const card = mobileCard(/16:52,927,104 C\/G/);
    fireEvent.click(card);
    // A browser cannot focus the mobile card once its responsive style hides it.
    vi.spyOn(card, "focus").mockImplementation(() => {});
    resize(true);
    expect(rowButton(rows()[1])).toHaveFocus();
  });

  it("attaches document keydown listeners only while the sheet is shown", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    render(explorer());
    const keydownAdds = () => add.mock.calls.filter(([type]) => type === "keydown").length;
    const keydownRemoves = () => remove.mock.calls.filter(([type]) => type === "keydown").length;

    expect(keydownAdds()).toBe(0);
    fireEvent.click(rows()[0]);
    expect(keydownAdds()).toBe(2);
    fireEvent.click(close());
    expect(keydownRemoves()).toBe(2);
  });

  it("moves focus to the opposite enabled step button or Close when Previous/Next reaches a boundary", async () => {
    const user = userEvent.setup();
    render(explorer());
    fireEvent.click(rows()[1]);
    expect(within(inspector()).getByText("2 of 4")).toBeInTheDocument();

    const prev = () => within(inspector()).getByRole("button", { name: "Previous locus" });
    const next = () => within(inspector()).getByRole("button", { name: "Next locus" });

    prev().focus();
    await user.keyboard("{Enter}");
    expect(within(inspector()).getByText("1 of 4")).toBeInTheDocument();
    expect(prev()).toBeDisabled();
    expect(next()).toHaveFocus();

    // Step to the last locus and ensure activating Next moves focus to Previous instead of dropping to body.
    await user.click(next());
    await user.click(next());
    expect(within(inspector()).getByText("3 of 4")).toBeInTheDocument();
    next().focus();
    await user.keyboard("{Enter}");
    expect(within(inspector()).getByText("4 of 4")).toBeInTheDocument();
    expect(next()).toBeDisabled();
    expect(prev()).toHaveFocus();
  });

  it("pulls focus back into the modal sheet when Tab or Shift+Tab is pressed from outside", async () => {
    const user = userEvent.setup();
    render(explorer());
    fireEvent.click(rows()[0]);
    const controls = Array.from(inspector().querySelectorAll<HTMLElement>(FOCUSABLE));

    // Simulate focus slipping out to document.body.
    close().blur();
    expect(document.activeElement).toBe(document.body);
    await user.tab();
    expect(controls[0]).toHaveFocus();

    controls[0].blur();
    expect(document.activeElement).toBe(document.body);
    await user.tab({ shift: true });
    expect(controls.at(-1)).toHaveFocus();
  });

  it("locks body scroll, sets overscroll-contain, marks outside page chrome inert, and cleans up completely", () => {
    document.body.style.overflow = "auto";
    const { unmount } = render(
      <>
        <header><button type="button">Site header</button></header>
        <main>
          <section><a href="#phenotypes">Hero breadcrumb</a></section>
          {explorer()}
        </main>
        <footer><a href="#about">Site footer</a></footer>
      </>,
    );
    expect(inspector()).toHaveClass("overscroll-contain");
    expect(document.body.style.overflow).toBe("auto");

    fireEvent.click(rows()[0]);
    expect(document.body.style.overflow).toBe("hidden");
    expect(screen.getByRole("button", { name: "Site header" }).closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Hero breadcrumb" }).closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Site footer" }).closest("[inert]")).not.toBeNull();
    expect(inspector().closest("[inert]")).toBeNull();

    fireEvent.click(close());
    expect(document.body.style.overflow).toBe("auto");
    expect(document.querySelector("[inert]")).toBeNull();

    // Unmounting while open also cleans up overflow and inert.
    fireEvent.click(rows()[0]);
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("auto");
    expect(document.querySelector("[inert]")).toBeNull();
    document.body.style.overflow = "";
  });

  it("focuses the located table row instead of restoring focus to the pre-sheet opener on Locate in table", async () => {
    const user = userEvent.setup();
    render(explorer());
    const openerRow = rows()[0];
    fireEvent.click(openerRow);
    expect(inspector()).toHaveAttribute("data-open", "true");

    await user.click(within(inspector()).getByRole("button", { name: "Next locus" }));
    await user.click(within(inspector()).getByRole("button", { name: "Next locus" }));
    expect(within(inspector()).getByText("3 of 4")).toBeInTheDocument();

    await user.click(within(inspector()).getByRole("button", { name: "Locate in table" }));
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(rowButton(rows()[2])).toHaveFocus();
    expect(rowButton(openerRow)).not.toHaveFocus();
  });

  it("exposes a modal dialog role only while open and passes axe checks", async () => {
    const { container } = render(explorer());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(rows()[0]);
    const dialog = screen.getByRole("dialog", { name: "Selected locus" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toContainElement(close());
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations).toEqual([]);
    fireEvent.click(close());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
