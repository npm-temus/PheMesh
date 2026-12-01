import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS } from "@/lib/datasets";

const mocks = vi.hoisted(() => ({
  hasLocalRelease: vi.fn(() => true),
  getLocalDataset: vi.fn(() => LOCAL_DATASET),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/pheweb/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/paths")>()),
  hasLocalRelease: mocks.hasLocalRelease,
}));
vi.mock("@/lib/pheweb/local-dataset", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/local-dataset")>()),
  getLocalDataset: mocks.getLocalDataset,
}));

import HomePage, { generateMetadata } from "./page";

beforeEach(() => {
  mocks.hasLocalRelease.mockReset().mockReturnValue(true);
  mocks.getLocalDataset.mockReset().mockReturnValue(LOCAL_DATASET);
});

it("defaults / to the All datasets search and directory even when a local release is mounted", async () => {
  const local = { ...LOCAL_DATASET, name: "Mounted cohort R1", shortName: "Cohort R1" };
  mocks.getLocalDataset.mockReturnValue(local);

  const metadata = await generateMetadata();
  expect(metadata.title).toBe("Search all datasets · PheMesh");
  expect(metadata.description).toContain(`all ${DATASETS.length} datasets`);

  const { container } = render(await HomePage({}));
  expect(screen.getByRole("heading", { level: 1, name: "Search all datasets" })).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`all ${DATASETS.length} datasets`))).toBeInTheDocument();
  expect(screen.getByText("mounted release")).toBeInTheDocument();
  const localRow = container.querySelector<HTMLElement>("#dataset-local");
  expect(localRow).not.toBeNull();
  expect(within(localRow!).getByRole("link", { name: "Mounted cohort R1" })).toHaveAttribute("href", "/local");
  expect(within(localRow!).getByRole("link", { name: "Explore Mounted cohort R1" })).toHaveAttribute("href", "/local");
  const uniqueDatasetHrefs = new Set(
    screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"))
      .filter((href): href is string => Boolean(href?.startsWith("/datasets/"))),
  );
  expect(uniqueDatasetHrefs.size).toBe(PUBLIC_DATASETS.length);
});

it("defaults / to the All datasets search and public biobank directory when no local release is mounted", async () => {
  mocks.hasLocalRelease.mockReturnValue(false);

  const metadata = await generateMetadata();
  expect(metadata.title).toBe("Search all datasets · PheMesh");
  expect(metadata.description).toContain(`all ${PUBLIC_DATASETS.length} public biobank datasets`);

  const { container } = render(await HomePage({}));
  expect(screen.getByRole("heading", { level: 1, name: "Search all datasets" })).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`all ${PUBLIC_DATASETS.length} datasets`))).toBeInTheDocument();
  expect(screen.queryByText(/No local association dataset/)).not.toBeInTheDocument();
  expect(container.querySelector("#dataset-local")).toBeNull();
  const uniqueDatasetHrefs = new Set(
    screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"))
      .filter((href): href is string => Boolean(href?.startsWith("/datasets/"))),
  );
  expect(uniqueDatasetHrefs.size).toBe(PUBLIC_DATASETS.length);
});
