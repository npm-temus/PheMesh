import { act, fireEvent, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { makeRow, singleAncestryRows, smallRows, syntheticRows, type StatSpec } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import { VariantSkeleton } from "@/features/variant-page/variant-skeleton";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import { parsePhewasRequestedState } from "@/features/visualizations-next/phewas/state";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;

const stat = (pval: number, beta: number | null = 0.1, se: number | null = 0.02, af: number | null = 0.2): StatSpec => (
  { pval, beta, se, af, maf: af === null ? null : Math.min(af, 1 - af) }
);

/**
 * A server has no `window` and no `document`. jsdom puts both on the global object, so a component that branches on
 * `typeof window`, or reads either during render, would take the CLIENT's path in a "server" render here too, and
 * every hydration check below would pass over it. Take both away for the duration of the render.
 */
function serverRender(element: () => ReactElement): string {
  vi.stubGlobal("window", undefined);
  vi.stubGlobal("document", undefined);
  try {
    return renderToString(element());
  } finally {
    vi.unstubAllGlobals();
  }
}

/**
 * The page is server-rendered and then hydrated. Everything else in this suite mounts from
 * scratch, so a server/client mismatch (a locale-dependent sort or count, a `window` read
 * during render, an unstable id, state that starts differently on the client) would pass all
 * of it. This renders the server markup, hydrates it with `hydrateRoot`, and requires React
 * to report nothing and the DOM to be unchanged.
 */
async function hydrate(element: () => ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  container.innerHTML = serverRender(element);
  const before = container.innerHTML;

  const recoverable = vi.fn();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, element(), { onRecoverableError: recoverable });
  });
  return {
    container,
    before,
    after: container.innerHTML,
    recoverable: () => recoverable.mock.calls,
    errors: () => consoleError.mock.calls.map((call) => call.map(String).join(" ")),
    async dispose() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function explorer(rows: PhewasTraitRow[], requested: PhewasRequestedState = {}) {
  const payload = encodeVariantPayload(rows, SAMPLE_ANCESTRIES);
  return function renderExplorer() {
    return <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={requested} />;
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/variant/16%3A53767042%3AT%3AC");
});
afterEach(() => {
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

describe("hydration", () => {
  const cases: [string, () => ReactElement][] = [
    ["the default view", explorer(smallRows())],
    ["a requested phenotype this variant has", explorer(smallRows(), { focus: "hdl" })],
    ["a requested phenotype this variant does not have", explorer(smallRows(), { focus: "zzz" })],
    ["a link from the earlier version of the page (ancestry and mode in the URL)", explorer(smallRows(), parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")))],
    ["a variant where only some ancestries have results", explorer(singleAncestryRows())],
    ["a variant where nothing passes (the card names the closest miss)", explorer([
      makeRow("a", "Cat", { "all-mega": stat(0.3), bangladesh: stat(0.03) }, "Alpha trait"),
      makeRow("b", "Cat", { "all-mega": stat(0.5), bangladesh: stat(0.9) }, "Beta trait"),
      makeRow("c", "Cat", { "all-mega": stat(0.9) }, "Gamma trait"),
    ])],
    ["a variant with a p-value at the floor and a result missing its β, SE and frequency", explorer([
      makeRow("floor", "Cat", { "all-mega": stat(0, 0.5, 0.01, 0.7) }, "Floor trait"),
      makeRow("sparse", null, { "all-mega": { pval: 0.2 }, bangladesh: { pval: 0.3 } }),
    ])],
    ["phenotype codes that need URL encoding", explorer([makeRow("a b/c?d#e", "Cat", { "all-mega": stat(1e-9) }, "Odd code")])],
    ["a variant with no results at all", explorer([makeRow("x", "C", {})])],
    ["a large variant (one page of rows, with the toolbar and the pager)", explorer(syntheticRows(800))],
    ["a variant with thousands of phenotypes (counts with separators)", explorer(
      Array.from({ length: 1200 }, (_, i) => makeRow(`l${i}`, `Category ${i % 7}`, { "all-mega": stat(i < 1100 ? 1e-9 : 0.5) }, `Large ${i}`)),
    )],
    ["the loading skeleton", () => <VariantSkeleton />],
  ];

  it.each(cases)("hydrates %s with no mismatch and no DOM change", async (_name, element) => {
    const result = await hydrate(element);
    expect(result.errors()).toEqual([]);
    expect(result.recoverable()).toEqual([]);
    expect(result.after).toBe(result.before);
    await result.dispose();
  });

  it("would notice a real mismatch (the check is not vacuous)", async () => {
    let first = true;
    const flaky = () => {
      const label = first ? "rendered on the server" : "rendered on the client";
      first = false;
      return <p>{label}</p>;
    };
    const result = await hydrate(flaky);
    expect(result.errors().length + result.recoverable().length).toBeGreaterThan(0);
    await result.dispose();
  });

  it("would notice a component that branches on typeof window, which the server and the client answer differently", async () => {
    const branching = () => <p>{typeof window === "undefined" ? "rendered on the server" : "rendered in the browser"}</p>;
    const result = await hydrate(branching);
    expect(result.before).toContain("rendered on the server");
    expect(result.errors().length + result.recoverable().length).toBeGreaterThan(0);
    await result.dispose();
  });

  it("renders without a window, as a server does, so an unguarded read of one fails here as it would in production", () => {
    expect(() => serverRender(() => <p>{String(window.innerWidth)}</p>)).toThrow();
    expect(typeof window).toBe("object"); // and the globals are back afterwards
    expect(typeof document).toBe("object");
  });

  it("would notice a mismatch in an id, which is how a generated aria-controls goes wrong", async () => {
    let first = true;
    const flaky = () => {
      const id = first ? "server-id" : "client-id";
      first = false;
      return <button type="button" aria-controls={id}>Controls something</button>;
    };
    const result = await hydrate(flaky);
    expect(result.errors().length + result.recoverable().length).toBeGreaterThan(0);
    await result.dispose();
  });
});

describe("the server markup", () => {
  /** What a reader sees before any script runs. It must be the page in the state the client starts in. */
  function serverPage(element: () => ReactElement) {
    const container = document.createElement("div");
    container.innerHTML = serverRender(element);
    document.body.append(container);
    return within(container);
  }

  it("is the whole page in its starting state: the sheet closed, the notes collapsed, the landscape present", () => {
    const page = serverPage(explorer(smallRows()));
    expect(page.getByRole("heading", { level: 2, name: "4 of 6 phenotypes are significant in at least one ancestry" })).toBeInTheDocument();
    expect(page.getByRole("complementary", { name: "Selected phenotype", hidden: true })).toHaveAttribute("data-open", "false");
    expect(page.getByRole("button", { name: "Data notes" })).toHaveAttribute("aria-expanded", "false");
    expect(page.getByRole("region", { name: /Association landscape/ })).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Hide landscape" })).toBeInTheDocument();
  });

  it("already lists the first page of phenotypes with the strongest selected, so it is useful before it hydrates", () => {
    const page = serverPage(explorer(smallRows()));
    const table = page.getByRole("table", { name: "Association results" });
    expect(within(table).getAllByRole("row")).toHaveLength(3 + 6);
    expect(within(table).getByRole("button", { name: "Body mass index" })).toHaveAttribute("aria-pressed", "true");
    expect(page.getByRole("heading", { level: 3, hidden: true })).toHaveTextContent("Body mass index");
  });

  it("selects a requested phenotype on the server, so the first paint is already on it", () => {
    const page = serverPage(explorer(smallRows(), { focus: "hdl" }));
    expect(page.getByRole("heading", { level: 3, hidden: true })).toHaveTextContent("hdl");
  });

  it("writes counts the same way on every machine: thousands separators come from a fixed locale", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => makeRow(`l${i}`, "Cat", { "all-mega": stat(i < 1100 ? 1e-9 : 0.5) }, `Large ${i}`));
    const page = serverPage(explorer(rows));
    expect(page.getByRole("heading", { level: 2, name: "1,100 of 1,200 phenotypes are significant in at least one ancestry" })).toBeInTheDocument();
    expect(page.getByText("Rows 1-25 of 1,200")).toBeInTheDocument();
  });
});

describe("a hydrated page", () => {
  it("responds to the reader exactly as a freshly mounted one does, still without a console error", async () => {
    const result = await hydrate(explorer(smallRows()));
    const inspector = screen.getByRole("complementary", { name: "Selected phenotype" });
    expect(inspector).toHaveAttribute("data-open", "false");

    const row = within(screen.getByRole("table", { name: "Association results" })).getByRole("button", { name: "LDL cholesterol" });
    fireEvent.click(row);
    expect(within(inspector).getByRole("heading", { level: 3 })).toHaveTextContent("LDL cholesterol");
    expect(inspector).toHaveAttribute("data-open", "true");
    expect(new URLSearchParams(window.location.search).get("focus")).toBe("ldl");

    fireEvent.click(screen.getByRole("button", { name: "Data notes" }));
    expect(screen.getByText("rel-test-1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("menu", { name: "Export" })).toBeInTheDocument();

    expect(result.errors()).toEqual([]);
    expect(result.recoverable()).toEqual([]);
    await result.dispose();
  });

  it("keeps the hydrated ids working: the finder's list is owned by its input", async () => {
    const result = await hydrate(explorer(smallRows()));
    const finder = within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("combobox", { name: "Find a phenotype" });
    fireEvent.focus(finder);
    fireEvent.change(finder, { target: { value: "hdl" } });
    const listbox = screen.getByRole("listbox", { name: "Matching phenotypes" });
    expect(finder).toHaveAttribute("aria-controls", listbox.id);
    expect(finder.getAttribute("aria-activedescendant")).toBe(within(listbox).getAllByRole("option")[0].id);
    expect(result.errors()).toEqual([]);
    await result.dispose();
  });
});
