import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAncestries } from "@/components/AncestryProvider";
import { ExportMenu } from "@/features/variant-page/export-menu";
import type { AncestryInfo } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES, SECOND_RELEASE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import { getAncestryInfos } from "@/lib/pheweb/queries";
import { useLocalDataset } from "@/components/DatasetProvider";
import * as localMetadata from "@/lib/pheweb/local-dataset";
import * as phewebPaths from "@/lib/pheweb/paths";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS } from "@/lib/datasets";

const connection = vi.hoisted(() => vi.fn(async () => {}));
const release = vi.hoisted(() => ({ ancestries: [] as readonly AncestryInfo[], pathname: "/" }));
vi.mock("next/server", () => ({ connection }));
vi.mock("@/components/SiteNav", () => ({ SiteNav: () => null }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  usePathname: () => release.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
// The layout reads the release's strata for its provider; most of these tests are about the chrome, not a data tree.
vi.mock("@/lib/pheweb/queries", () => ({ getAncestryInfos: vi.fn(() => release.ancestries) }));

import SiteLayout from "./layout";
import LocalLayout from "./(local)/layout";

/**
 * The whole chain a deployment relies on, in one place: the EXPORTS_ENABLED
 * variable, read by the SERVER layout, carried by the provider, obeyed by a
 * client component that knows nothing about the environment.
 */
async function renderLayout() {
  const page = <ExportMenu items={[{ label: "Results · CSV", onSelect: () => {} }]} />;
  return render(await SiteLayout({ children: page }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  release.ancestries = [];
  release.pathname = "/";
});

/** A client component that names an ancestry the way the rest of the site does, standing in for any of them. */
function Names({ ids }: { ids: readonly string[] }) {
  const ancestries = useAncestries();
  return <p data-testid="names">{ids.map((id) => `${ancestries.label(id)}${ancestries.isPooled(id) ? "*" : ""}`).join(", ")}</p>;
}

function LocalMetadata() {
  return <code data-testid="local-metadata">{JSON.stringify(useLocalDataset())}</code>;
}

describe("(site) layout and the release's ancestries", () => {
  it("does not load a local catalog in the shared shell", async () => {
    render(await SiteLayout({ children: <Names ids={["srilanka"]} /> }));
    expect(getAncestryInfos).not.toHaveBeenCalled();
  });

  it("hands mounted local dataset metadata to client components, defaults / to All datasets, and shows Local chrome on /local", async () => {
    vi.spyOn(phewebPaths, "hasLocalRelease").mockReturnValue(true);
    vi.spyOn(localMetadata, "getLocalDataset").mockReturnValue({
      ...LOCAL_DATASET,
      name: "Configured local release",
      participants: "50,000",
      methods: [{ title: "Study methods", text: "Documented protocol" }],
      releaseNotesFile: "notes.md",
    });
    const first = render(await SiteLayout({ children: <LocalMetadata /> }));
    const metadata = screen.getByTestId("local-metadata").textContent;
    expect(metadata).toContain("Configured local release");
    expect(metadata).toContain("50,000");
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("all-datasets");
    expect(
      screen.getByRole("option", { name: `All datasets (${DATASETS.length} biobanks)` }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("All datasets")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "Configured local release" })).toHaveValue("local");
    expect(getAncestryInfos).not.toHaveBeenCalled();
    first.unmount();

    release.pathname = "/local";
    render(await SiteLayout({ children: <LocalMetadata /> }));
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("local");
    expect(screen.getByText("Local dataset")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Configured local release" })).toHaveValue("local");
    expect(getAncestryInfos).not.toHaveBeenCalled();
  });

  it("defaults / to All datasets and omits the local dataset option when no local release is mounted", async () => {
    vi.spyOn(phewebPaths, "hasLocalRelease").mockReturnValue(false);
    const { container } = render(await SiteLayout({ children: <p>Page body</p> }));
    expect(container.querySelector('option[value="local"]')).toBeNull();
    expect(container.querySelector('optgroup[label="Local release"]')).toBeNull();
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue("all-datasets");
    expect(
      screen.getByRole("option", { name: `All datasets (${PUBLIC_DATASETS.length} biobanks)` }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("All datasets")).toHaveLength(2);
    expect(screen.queryByText("No local dataset")).not.toBeInTheDocument();
    expect(getAncestryInfos).not.toHaveBeenCalled();
  });

  it("hands the sample's strata to a client component, with the label the data spells differently", async () => {
    release.ancestries = SAMPLE_ANCESTRIES;
    render(await SiteLayout({ children: await LocalLayout({ children: <Names ids={["all-mega", "srilanka"]} /> }) }));
    expect(screen.getByTestId("names")).toHaveTextContent("All-mega*, Sri Lanka");
  });

  it("hands over another release's strata instead, because they are read from the data on every request", async () => {
    release.ancestries = SECOND_RELEASE_ANCESTRIES;
    render(await SiteLayout({ children: await LocalLayout({ children: <Names ids={["trans", "chinese"]} /> }) }));
    expect(screen.getByTestId("names")).toHaveTextContent("Trans-ethnic*, Chinese");
  });

  it("renders without any strata when there is no readable release, naming an unknown ancestry by its id", async () => {
    render(await SiteLayout({ children: <Names ids={["srilanka"]} /> }));
    expect(screen.getByTestId("names")).toHaveTextContent("Srilanka");
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("renders a visually-hidden skip link as the first focusable element pointing at focusable #main-content", async () => {
    const { container } = render(await SiteLayout({ children: <p>Page body</p> }));
    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(skipLink.className).toContain("sr-only");
    expect(skipLink.className).toContain("focus:not-sr-only");

    const firstFocusable = container.querySelector("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])");
    expect(firstFocusable).toBe(skipLink);

    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toHaveAttribute("tabindex", "-1");

    const licenseLink = screen.getByRole("link", { name: "MIT License (opens in a new tab)" });
    expect(licenseLink).toHaveAttribute("href", "https://opensource.org/licenses/MIT");
    expect(licenseLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("region", { name: "Dataset switcher" })).toBeInTheDocument();
  });
});

describe("(site) layout and EXPORTS_ENABLED", () => {
  it("shows the Export button when the variable is unset", async () => {
    vi.stubEnv("EXPORTS_ENABLED", undefined);
    await renderLayout();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
  });

  it("shows it when the variable is true", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "true");
    await renderLayout();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
  });

  it("removes it when the variable is false, and still renders the page chrome", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    await renderLayout();
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
  });

  it("reads the variable on every render, not once when the module loads", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "true");
    const first = await renderLayout();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    first.unmount();

    vi.stubEnv("EXPORTS_ENABLED", "false");
    await renderLayout();
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
  });

  it("waits for a real request first, so no route can be prerendered with the value frozen in", async () => {
    await renderLayout();
    expect(connection).toHaveBeenCalledTimes(1);
  });
});
