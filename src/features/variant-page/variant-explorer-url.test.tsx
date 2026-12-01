import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { smallRows } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import { parsePhewasRequestedState } from "@/features/visualizations-next/phewas/state";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import { startNavigationFeedback, stopNavigationFeedback } from "@/lib/navigation-feedback";

const navigation = vi.hoisted(() => ({ pathname: "/", search: null as string | null }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  usePathname: () => navigation.pathname,
  useSearchParams: () => (navigation.search === null ? null : new URLSearchParams(navigation.search)),
}));

/**
 * The address bar follows the selection. Two things the other tests do not do: run the page the way React's StrictMode
 * runs it in development (every effect twice at mount), and meet a browser that refuses to rewrite the history.
 */
vi.setConfig({ testTimeout: 20_000 });

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
const PATH = `/variant/${encodeURIComponent("16:53767042:T:C")}`;
const HEADER_ROWS = 3;

function page(requested: ReturnType<typeof parsePhewasRequestedState> = {}) {
  return <VariantExplorer payload={encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES)} variantId="16:53767042:T:C" release={RELEASE} requested={requested} />;
}

const table = () => screen.getByRole("table", { name: "Association results" });
const dataRows = () => within(table()).getAllByRole("row").slice(HEADER_ROWS);
const rowFor = (label: string) => dataRows().find((row) => within(row).getByRole("button").textContent === label)!;

beforeEach(() => {
  navigation.pathname = PATH;
  navigation.search = null;
  window.history.replaceState(null, "", PATH);
});
afterEach(() => {
  stopNavigationFeedback();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("under StrictMode, which runs every effect twice at mount", () => {
  it("does not touch the address bar of a link the reader arrived on", () => {
    // A link from the earlier page: the explorer ignores ancestry and mode, but must not rewrite them away unprompted.
    window.history.replaceState(null, "", `${PATH}?ancestry=pakistan&mode=compare&focus=hdl`);
    const write = vi.spyOn(window.history, "replaceState");
    render(<StrictMode>{page(parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")))}</StrictMode>);
    expect(write).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?ancestry=pakistan&mode=compare&focus=hdl");
  });

  it("writes once for a selection, with the focus alone", async () => {
    window.history.replaceState(null, "", `${PATH}?ancestry=pakistan&mode=compare&focus=hdl`);
    const user = userEvent.setup();
    render(<StrictMode>{page(parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")))}</StrictMode>);
    const write = vi.spyOn(window.history, "replaceState");
    await user.click(rowFor("HbA1c"));
    expect(write).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?focus=hba1c");
  });
});

it("uses the provider's public dataset when the address bar still has a local route", async () => {
  const scopedPath = `/datasets/ukb-saige${PATH}`;
  navigation.pathname = scopedPath;
  const user = userEvent.setup();
  render(<DatasetProvider>{page()}</DatasetProvider>);
  expect(window.location.pathname).toBe(PATH);
  const write = vi.spyOn(window.history, "replaceState");

  await user.click(rowFor("HbA1c"));

  expect(write).toHaveBeenCalledTimes(1);
  expect(window.location.pathname).toBe(scopedPath);
  expect(window.location.search).toBe("?focus=hba1c");
});

describe("when the browser refuses to rewrite the history", () => {
  it("keeps working, and the selection still changes", async () => {
    // Safari throws SecurityError after 100 replaceState calls in 30 seconds.
    const refuse = vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new DOMException("Attempt to use history.replaceState() more than 100 times per 30 seconds", "SecurityError");
    });
    const user = userEvent.setup();
    render(page());
    await user.click(rowFor("hdl"));
    expect(refuse).toHaveBeenCalled();
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("hdl");
    await user.keyboard("{Escape}");
    await user.click(rowFor("HbA1c"));
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("HbA1c");
  });
});

describe("post-mount focus updates and deferred replaceState", () => {
  it("reconciles requested.focus changes after mount without writing back to history", () => {
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    const { rerender } = render(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hdl" }} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("hdl");
    const write = vi.spyOn(window.history, "replaceState");
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hba1c" }} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("HbA1c");
    expect(write).not.toHaveBeenCalled();
  });

  it("does not drop a deferred replaceState when the URL-sync effect re-runs before navigation settles", async () => {
    const user = userEvent.setup();
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    const { rerender } = render(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{}} />,
    );
    const write = vi.spyOn(window.history, "replaceState");
    startNavigationFeedback();
    await user.click(rowFor("hdl"));
    expect(write).not.toHaveBeenCalled();

    // Force the URL-sync effect to tear down and re-run (changing basePath) while navigation is still pending.
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:A" release={RELEASE} requested={{}} />,
    );
    expect(write).not.toHaveBeenCalled();

    stopNavigationFeedback();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(window.location.search).toBe("?focus=hdl");
  });

  it("resyncs selected phenotype on soft-navigation back to the initial requestedFocus after local replaceState selections", async () => {
    const user = userEvent.setup();
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    navigation.search = "focus=hdl";
    window.history.replaceState(null, "", `${PATH}?focus=hdl`);

    const { rerender } = render(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hdl" }} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("hdl");

    // User clicks LDL cholesterol: local state updates and replaceState updates the router's searchParams.
    await user.click(rowFor("LDL cholesterol"));
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("LDL cholesterol");
    expect(window.location.search).toBe("?focus=ldl");

    // Next.js patches history.replaceState to restore searchParams to ?focus=ldl (requested prop stays { focus: "hdl" }).
    navigation.search = "focus=ldl";
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hdl" }} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("LDL cholesterol");

    // Now the user soft-navigates back to the initial ?focus=hdl URL (same requestedFocus as at mount!).
    const write = vi.spyOn(window.history, "replaceState");
    navigation.search = "focus=hdl";
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hdl" }} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("hdl");
    expect(write).not.toHaveBeenCalled();

    // Also works when navigating back to an unfocused URL (empty searchParams).
    await user.click(rowFor("HbA1c"));
    navigation.search = "focus=hba1c";
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{ focus: "hdl" }} />,
    );
    write.mockClear();
    navigation.search = "";
    rerender(
      <VariantExplorer payload={payload} variantId="16:53767042:T:C" release={RELEASE} requested={{}} />,
    );
    expect(within(screen.getByRole("complementary", { name: "Selected phenotype" })).getByRole("heading", { level: 3 }).textContent).toBe("Body mass index");
    expect(write).not.toHaveBeenCalled();
  });
});

describe("data notes provenance on public vs local datasets", () => {
  it("displays content-addressed snapshotId as Source snapshot on public datasets and falls back cleanly when absent", async () => {
    const user = userEvent.setup();
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    navigation.pathname = `/datasets/ukb-saige${PATH}`;

    const { unmount } = render(
      <DatasetProvider>
        <VariantExplorer
          payload={payload}
          variantId="16:53767042:T:C"
          release={{ releaseId: "public-ukb-saige", sourceVersion: null, snapshotId: "snapshot-v1-abc123" }}
          requested={{}}
        />
      </DatasetProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    expect(screen.getByText(/Source snapshot/)).toHaveTextContent("Source snapshot snapshot-v1-abc123.");
    expect(screen.queryByText("public-ukb-saige")).not.toBeInTheDocument();
    unmount();

    // When snapshotId is absent on a public dataset, do not mislabel static releaseId as Source snapshot.
    render(
      <DatasetProvider>
        <VariantExplorer
          payload={payload}
          variantId="16:53767042:T:C"
          release={{ releaseId: "public-ukb-saige", sourceVersion: null }}
          requested={{}}
        />
      </DatasetProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    expect(screen.getByText(/Data release/)).toHaveTextContent("Data release public-ukb-saige.");
    expect(screen.queryByText(/Source snapshot/)).not.toBeInTheDocument();
  });
});
