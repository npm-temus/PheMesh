import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DatasetProvider } from "@/components/DatasetProvider";
import type { CapabilityIssue } from "@/features/visualizations-next/contracts";
import { getCapabilityCopy } from "@/features/visualizations-next/capabilities";
import { PlotIssue } from "./plot-issue";

const navigation = vi.hoisted(() => ({ pathname: "/pheno/RP_TEST", search: "", replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, refresh: navigation.refresh }),
  usePathname: () => navigation.pathname,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

beforeEach(() => {
  navigation.pathname = "/pheno/RP_TEST";
  navigation.search = "";
  navigation.replace.mockReset();
  navigation.refresh.mockReset();
});

describe("phenotype plot issues", () => {
  it.each([
    { status: "unavailable", code: "series_missing", metadata: null },
    { status: "unavailable", code: "source_invalid", metadata: null },
    { status: "empty", code: "no_matching_variants", metadata: null },
    { status: "error", code: "query_timeout", retryable: true, metadata: null },
  ] satisfies CapabilityIssue[])("keeps the notice for $code without a chart or export controls", (issue) => {
    const { container } = render(<PlotIssue issue={issue} ancestryLabel="Bangladesh" />);
    expect(screen.getByRole("heading", { name: "Manhattan plot" })).toBeInTheDocument();
    expect(screen.getByText(getCapabilityCopy(issue.code).description)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(container.querySelector("canvas")).toBeNull();
    expect(screen.queryByRole("button", { name: /Export|Plot data/ })).not.toBeInTheDocument();
  });

  it("renders a Retry button calling router.refresh() on retryable errors and omits it on non-error issues", async () => {
    let settle!: () => void;
    navigation.refresh.mockReturnValue(new Promise<void>((resolve) => { settle = resolve; }));
    const user = userEvent.setup();
    const { rerender } = render(
      <PlotIssue issue={{ status: "error", code: "query_timeout", retryable: true, metadata: null }} ancestryLabel="Bangladesh" />,
    );

    const retry = screen.getByRole("button", { name: "Retry" });
    await user.click(retry);
    expect(navigation.refresh).toHaveBeenCalledOnce();
    expect(await screen.findByRole("button", { name: "Retrying…" })).toBeDisabled();
    await act(async () => settle());
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();

    rerender(<PlotIssue issue={{ status: "unavailable", code: "series_missing", metadata: null }} ancestryLabel="Bangladesh" />);
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("omits Reset to All on source_not_supplied when no filter is active to avoid a dead-end reload loop", () => {
    navigation.pathname = "/datasets/ukb-topmed/pheno/RP_TEST";
    navigation.search = "ancestry=study-cohort";
    render(
      <DatasetProvider>
        <PlotIssue issue={{ status: "unavailable", code: "source_not_supplied", metadata: null }} ancestryLabel="Study cohort" />
      </DatasetProvider>,
    );
    expect(screen.queryByRole("button", { name: "Reset to All" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Consequence" })).not.toBeInTheDocument();
    expect(screen.getByText(/Plot summary data was not supplied for this stratum/i)).toBeInTheDocument();
  });

  it("restores consequences without dropping source-AF bounds or ancestry on local datasets", async () => {
    navigation.pathname = "/pheno/RP_TEST";
    navigation.search = "ancestry=bangladesh&afFilterPreset=snv:custom:0.8:1&csq=lof&focus=1:100:A:C";
    render(
      <DatasetProvider>
        <PlotIssue issue={{ status: "unavailable", code: "source_not_supplied", metadata: null }} ancestryLabel="Bangladesh" />
      </DatasetProvider>,
    );
    expect(screen.getByRole("radio", { name: "High-impact / pLoF" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "All" })).toBeEnabled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reset to All" }));

    const [href, options] = navigation.replace.mock.lastCall!;
    const url = new URL(href, "https://app.test");
    expect(url.pathname).toBe(navigation.pathname);
    expect(url.searchParams.get("afFilterPreset")).toBe("snv:custom:0.8:1");
    expect(url.searchParams.get("ancestry")).toBe("bangladesh");
    expect(url.searchParams.has("csq")).toBe(false);
    expect(url.searchParams.has("focus")).toBe(false);
    expect(options).toEqual({ scroll: false });
  });

  it("resets both afFilterPreset and csq to All on public summaries instead of looping", async () => {
    navigation.pathname = "/datasets/ukb-topmed/pheno/RP_TEST";
    navigation.search = "ancestry=study-cohort&afFilterPreset=snv:custom:0.8:1&csq=lof&focus=1:100:A:C";
    render(
      <DatasetProvider>
        <PlotIssue issue={{ status: "unavailable", code: "source_not_supplied", metadata: null }} ancestryLabel="Study cohort" />
      </DatasetProvider>,
    );
    expect(screen.getByText(/AF, variant-class, and consequence filters are unavailable on public summaries/i)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Consequence" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reset to All" }));

    const [href, options] = navigation.replace.mock.lastCall!;
    const url = new URL(href, "https://app.test");
    expect(url.pathname).toBe(navigation.pathname);
    expect(url.searchParams.get("afFilterPreset")).toBe("all:all");
    expect(url.searchParams.get("ancestry")).toBe("study-cohort");
    expect(url.searchParams.has("csq")).toBe(false);
    expect(url.searchParams.has("focus")).toBe(false);
    expect(options).toEqual({ scroll: false });
  });

  it("resets afFilterPreset to all:all when preset is filtered and csq is All", async () => {
    navigation.pathname = "/pheno/RP_TEST";
    navigation.search = "ancestry=study-cohort&afFilterPreset=snv:0.05-1&focus=1:100:A:C";
    render(
      <DatasetProvider>
        <PlotIssue issue={{ status: "unavailable", code: "source_not_supplied", metadata: null }} ancestryLabel="Study cohort" />
      </DatasetProvider>,
    );
    expect(screen.getByText(/AF, variant-class, and consequence filters are unavailable on public summaries/i)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reset to All" }));

    const [href, options] = navigation.replace.mock.lastCall!;
    const url = new URL(href, "https://app.test");
    expect(url.searchParams.get("afFilterPreset")).toBe("all:all");
    expect(url.searchParams.get("ancestry")).toBe("study-cohort");
    expect(url.searchParams.has("csq")).toBe(false);
    expect(url.searchParams.has("focus")).toBe(false);
    expect(options).toEqual({ scroll: false });
  });

  it("announces retryable errors as alert and non-error issues as status without pulling Radix or VisualizationToolbar", () => {
    const { rerender } = render(
      <PlotIssue issue={{ status: "error", code: "query_timeout", retryable: true, metadata: null }} ancestryLabel="Bangladesh" />,
    );
    expect(screen.getByRole("alert")).toHaveAttribute("data-capability-code", "query_timeout");

    rerender(<PlotIssue issue={{ status: "unavailable", code: "series_missing", metadata: null }} ancestryLabel="Bangladesh" />);
    expect(screen.getByRole("status")).toHaveAttribute("data-capability-code", "series_missing");

    const source = readFileSync(join(process.cwd(), "src/features/phenotype-page/plot-issue.tsx"), "utf8");
    expect(source).not.toMatch(/visualization-toolbar|visualization-workspace|ui\/button|radix-ui/);
  });
});
