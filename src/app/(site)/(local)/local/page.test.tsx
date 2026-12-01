import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DATASETS } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";

const mocks = vi.hoisted(() => ({
  getCatalogCounts: vi.fn(),
  loadDatasetReleaseNotes: vi.fn(),
  hasLocalRelease: vi.fn(() => true),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/local",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/pheweb/queries", () => ({ getCatalogCounts: mocks.getCatalogCounts }));
vi.mock("@/lib/release-notes-source", () => ({ loadDatasetReleaseNotes: mocks.loadDatasetReleaseNotes }));
vi.mock("@/lib/pheweb/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/paths")>()),
  hasLocalRelease: mocks.hasLocalRelease,
}));
vi.mock("@/components/SearchBar", () => ({ default: () => <div data-testid="search-bar" /> }));
import LocalHomePage from "./page";

beforeEach(() => {
  mocks.hasLocalRelease.mockReset().mockReturnValue(true);
});

it("shows the unmounted notice alongside the public biobank directory if a mounted local release becomes unreadable", async () => {
  mocks.getCatalogCounts.mockImplementationOnce(() => {
    throw new NoValidReleaseError("No valid PheWeb release");
  });
  render(await LocalHomePage({}));
  expect(screen.getByRole("heading", { level: 1, name: "PheMesh" })).toBeInTheDocument();
  expect(screen.getByText(/No local association dataset is currently available/)).toBeInTheDocument();
  const publicDatasets = DATASETS.filter((dataset) => dataset.source === "public");
  expect(screen.getAllByRole("link").filter((link) => link.getAttribute("href")?.startsWith("/datasets/"))).toHaveLength(publicDatasets.length);
  expect(mocks.loadDatasetReleaseNotes).not.toHaveBeenCalled();
});

it("omits the divider when release notes are empty, and renders it when releases exist", async () => {
  mocks.getCatalogCounts.mockReturnValue({ traits: 10, ancestries: 4, series: 40 });
  mocks.loadDatasetReleaseNotes.mockResolvedValueOnce({ releases: [], notices: [] });

  const { container, unmount } = render(await LocalHomePage({}));
  expect(container.querySelector(".h-px")).toBeNull();
  expect(screen.queryByText("Release notes")).not.toBeInTheDocument();
  unmount();

  mocks.loadDatasetReleaseNotes.mockResolvedValueOnce({
    releases: [{ version: "1.0", date: "2026-01-15", notes: [[{ type: "text", text: "Initial release." }]] }],
    notices: [],
  });
  const second = render(await LocalHomePage({}));
  expect(second.container.querySelector(".h-px")).not.toBeNull();
  expect(screen.getByRole("heading", { name: "Release notes" })).toBeInTheDocument();
});

it("renders the hero, quick-access symmetry, and dataset directory when a local release is mounted", async () => {
  mocks.getCatalogCounts.mockReturnValue({ traits: 120, ancestries: 4, series: 480 });
  mocks.loadDatasetReleaseNotes.mockResolvedValueOnce({ releases: [], notices: [] });

  render(await LocalHomePage({}));

  expect(screen.getByRole("heading", { level: 1, name: /Explore Local dataset association results/ })).toBeInTheDocument();
  expect(screen.getByText(/configured local PheWeb release/)).toBeInTheDocument();
  expect(screen.getByText("4 ancestries")).toBeInTheDocument();
  expect(screen.getByText("120 phenotypes")).toBeInTheDocument();
  expect(screen.getByText("p ≤ 5×10⁻⁸")).toBeInTheDocument();

  expect(screen.getByRole("heading", { name: "Explore other datasets" })).toBeInTheDocument();
  const publicDatasets = DATASETS.filter((dataset) => dataset.id !== "local");
  for (const dataset of publicDatasets) {
    expect(
      screen.getByRole("link", { name: new RegExp(dataset.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }),
    ).toHaveAttribute("href", `/datasets/${dataset.id}`);
  }
});
