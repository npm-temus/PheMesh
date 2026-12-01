import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { DatasetProvider } from "./DatasetProvider";
import { DatasetSelector } from "./DatasetSelector";
import { DatasetLoadStatus } from "./DatasetLoadStatus";
import { DatasetUnavailable } from "./DatasetUnavailable";
import { DatasetLoading } from "./DatasetLoading";

const navigation = vi.hoisted(() => ({
  pathname: "/datasets/ukb-topmed/pheno/250.2",
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));

const dataset = getDataset("ukb-topmed")!;
const failure = <DatasetUnavailable dataset={dataset} message="The source returned HTTP 503." invalid={false} checkedAt={100} />;
function Visit({ children = failure }: { children?: React.ReactNode }) {
  return <DatasetProvider><DatasetSelector />{children}</DatasetProvider>;
}
beforeEach(() => {
  navigation.pathname = "/datasets/ukb-topmed/pheno/250.2";
  navigation.refresh.mockReset();
});

describe("recovering from a dataset source outage", () => {
  it("names the affected study, flags its failed load in the selector, and keeps technical details collapsed", () => {
    render(<Visit />);
    expect(screen.getByRole("heading", { name: dataset.name })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The study’s data source may be offline or unreachable.");
    expect(screen.getByRole("option", { name: `${dataset.name} · Last load failed` })).toBeInTheDocument();
    expect(screen.getByText("Last load failed")).toBeInTheDocument();
    const details = screen.getByText("Connection details").closest("details");
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("HTTP 503");
    expect(screen.getByRole("link", { name: "View study details" })).toHaveAttribute("href", "/datasets/ukb-topmed/about");
    const website = screen.getByRole("link", { name: /Open study website/ });
    expect(website).toHaveAccessibleName(/opens in a new tab/i);
    expect(website).toHaveClass("min-h-11");
    expect(screen.queryByText(/association_data_unavailable/)).not.toBeInTheDocument();
  });

  it("shows retry progress, prevents repeated retries, and leaves dataset switching usable", async () => {
    let finish!: () => void;
    navigation.refresh.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<Visit />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(navigation.refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled();
    expect(screen.getByRole("region", { name: "Dataset recovery" })).not.toHaveAttribute("aria-busy");
    expect(screen.getByText("Reconnecting to the study’s data source…")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Dataset" })).not.toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Choose another dataset" })).not.toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByText("Still unable to load this view. You can retry or choose another dataset.")).toBeInTheDocument();
  });

  it("switches to the chosen study's home without carrying a failed trait or filters", () => {
    render(<Visit />);
    const selector = screen.getByRole("combobox", { name: "Choose another dataset" });
    expect(selector).toHaveValue("");
    expect(selector.querySelector(`option[value="${dataset.id}"]`)).toBeNull();
    fireEvent.change(selector, { target: { value: "bbj" } });
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/datasets/bbj");
  });

  it("remembers failed loads by study during the visit without marking other sources as online", () => {
    const { rerender } = render(<Visit />);
    navigation.pathname = "/datasets/bbj";
    rerender(<Visit><p>Another study</p></Visit>);
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("bbj");
    expect(screen.getByRole("option", { name: `${dataset.name} · Last load failed` })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "BioBank Japan PheWeb" })).toBeInTheDocument();
    expect(screen.queryByText("Last load failed")).not.toBeInTheDocument();
    expect(screen.queryByText(/online|healthy/i)).not.toBeInTheDocument();
  });

  it("clears the failure after results recover and ignores an older cached failure", () => {
    const { rerender } = render(<Visit />);
    rerender(<Visit><DatasetLoadStatus datasetId={dataset.id} failed={false} checkedAt={200} /><p>Recovered results</p></Visit>);
    expect(screen.queryByText("Last load failed")).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: dataset.name })).toBeInTheDocument();
    rerender(<Visit />);
    expect(screen.queryByText("Last load failed")).not.toBeInTheDocument();
  });

  it("provides a named loading state while the data source responds", () => {
    render(<Visit><DatasetLoading /></Visit>);
    expect(screen.getByRole("status")).toHaveTextContent(dataset.name);
    expect(screen.getByRole("status")).toHaveTextContent("You can choose another dataset above while you wait.");
  });
});
