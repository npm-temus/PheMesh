import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({
  refresh: vi.fn(),
  params: null as Record<string, string | string[]> | null,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: navigation.refresh }),
  useParams: () => navigation.params,
}));

import PhenotypeNotFound from "@/features/phenotype-page/not-found";
import { PhenotypeHero } from "@/features/phenotype-page/phenotype-hero";
import { PhenotypeSkeleton } from "@/features/phenotype-page/phenotype-skeleton";
import { SkeletonHero } from "@/features/phenotype-page/skeleton-hero";
import { RetryableAssociationDataUnavailable } from "@/components/associations/RetryableAssociationDataUnavailable";

beforeEach(() => {
  navigation.refresh.mockReset();
  navigation.params = null;
});

describe("RetryableAssociationDataUnavailable, the route failure", () => {
  it("announces the failure as an alert, with the copy and code every data route uses", () => {
    render(<RetryableAssociationDataUnavailable />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Association data is temporarily unavailable. Please retry.");
    expect(alert).toHaveTextContent("association_data_unavailable");
  });

  it("Retry re-runs the server render with router.refresh()", async () => {
    const user = userEvent.setup();
    render(<RetryableAssociationDataUnavailable />);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(navigation.refresh).toHaveBeenCalledOnce();
  });

  it("holds the button disabled, and says so, while a slow refresh is in flight", async () => {
    let settle!: () => void;
    navigation.refresh.mockReturnValue(new Promise<void>((resolve) => { settle = resolve; }));
    const user = userEvent.setup();
    render(<RetryableAssociationDataUnavailable />);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    const pending = await screen.findByRole("button", { name: "Retrying…" });
    expect(pending).toBeDisabled();
    await user.click(pending);
    expect(navigation.refresh).toHaveBeenCalledOnce();

    await act(async () => settle());
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("keeps a 44px touch target on the button", () => {
    render(<RetryableAssociationDataUnavailable />);
    expect(screen.getByRole("button", { name: "Retry" })).toHaveClass("min-h-11");
  });
});

describe("the not-found page", () => {
  const sentence = () => screen.getByText(/in this release\. Check the trait ID, or search again\./).closest("p")!;

  it("names the trait id that was asked for, in mono", () => {
    navigation.params = { trait: "fan31_bmi_typo" };
    render(<PhenotypeNotFound />);
    expect(sentence()).toHaveTextContent("We couldn’t find fan31_bmi_typo in this release. Check the trait ID, or search again.");
    const id = screen.getByText("fan31_bmi_typo");
    expect(id.tagName).toBe("CODE");
    expect(id).toHaveClass("font-mono", "break-all");
  });

  it("decodes a percent-encoded segment", () => {
    navigation.params = { trait: "Type%202%20diabetes" };
    render(<PhenotypeNotFound />);
    expect(screen.getByText("Type 2 diabetes").tagName).toBe("CODE");
  });

  it("shows a segment that does not decode as it is, rather than throwing", () => {
    navigation.params = { trait: "100%" };
    render(<PhenotypeNotFound />);
    expect(screen.getByText("100%").tagName).toBe("CODE");
  });

  it("falls back to 'that phenotype' when there is no id to name", () => {
    const none: Array<typeof navigation.params> = [null, {}, { trait: "" }, { trait: "   " }, { trait: ["a", "b"] }];
    for (const params of none) {
      navigation.params = params;
      const { unmount } = render(<PhenotypeNotFound />);
      expect(sentence()).toHaveTextContent("We couldn’t find that phenotype in this release. Check the trait ID, or search again.");
      expect(document.querySelector("code")).not.toBeInTheDocument();
      unmount();
    }
  });

  it("keeps its heading and the two ways out", () => {
    navigation.params = { trait: "x" };
    render(<PhenotypeNotFound />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Phenotype not found");
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/local");
    expect(screen.getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", "/phenotypes");
  });
});

describe("the loading skeleton", () => {
  it("announces that results are loading, politely, and says what is being prepared", () => {
    render(<PhenotypeSkeleton />);
    const status = screen.getByText("Loading phenotype results").closest("[role='status']");
    expect(status).toHaveAttribute("aria-live", "polite");
    // For sighted readers only: the live region's own text is the announcement.
    expect(screen.getByText(/Preparing the Manhattan plot/)).toHaveTextContent("Preparing the Manhattan plot…");
    expect(screen.getByText(/Preparing the Manhattan plot/).closest("[aria-hidden='true']")).toBeInTheDocument();
  });

  it("is wholly decorative apart from the announcement: no heading, landmark, link or button", () => {
    const { container } = render(<PhenotypeSkeleton />);
    expect(container.querySelector("h1, h2, h3, nav, a, button, [tabindex]")).not.toBeInTheDocument();
    expect(container.querySelectorAll("[role='status']")).toHaveLength(1);
  });

  it("shapes the identity band like the real one: the breadcrumb, the eyebrow, a pulsing title bar and a button", () => {
    const { container } = render(<SkeletonHero />);
    const band = container.querySelector("section")!;
    expect(band).toHaveAttribute("aria-hidden", "true");
    expect(band.textContent).toContain("Home");
    expect(band.textContent).toContain("Phenotypes");
    expect(band.textContent).toContain("Phenotype");
    expect(container.getElementsByClassName("animate-pulse")).toHaveLength(2);
    for (const bar of container.getElementsByClassName("animate-pulse")) expect(bar).toHaveClass("motion-reduce:animate-none");
    // One button placeholder, 44px on a phone and 38px from `sm` up, like the real button.
    const buttons = container.getElementsByClassName("sm:h-[38px]");
    expect(buttons).toHaveLength(1);
    for (const button of buttons) expect(button).toHaveClass("h-11");
  });

  it("has the real band's outer padding, leading and purple dotted background, so nothing moves when it is replaced", () => {
    const skeleton = render(<SkeletonHero />).container.querySelector("section")!;
    const real = render(<PhenotypeHero label="Body Mass Index" />).container.querySelector("section")!;
    expect(skeleton.className).toBe(real.className);
    expect(skeleton.getAttribute("style")).toBe(real.getAttribute("style"));
    expect(skeleton).toHaveStyle({ backgroundColor: "#584199" });
    const breadcrumbLinks = real.querySelectorAll("nav a");
    expect(breadcrumbLinks).toHaveLength(3);
    for (const link of breadcrumbLinks) {
      expect(link.className).toContain("focus-visible:ring-white");
      expect(link.className).toContain("focus-visible:ring-offset-[#584199]");
    }
  });

  it("places the plot and table placeholders below the ancestry tiles", () => {
    const { container } = render(<PhenotypeSkeleton />);
    const plot = screen.getByText(/Preparing the Manhattan plot/);
    const column = plot.parentElement!;
    expect(column.children).toHaveLength(2);
    expect(plot.nextElementSibling).toHaveClass("h-[260px]");
    expect(column).toHaveClass("grid", "min-w-0", "gap-8");
    expect(column.parentElement).toHaveClass("min-[1100px]:grid-cols-[minmax(0,1fr)_352px]");
    const tiles = container.querySelector("[data-phenotype-page-loading] > .app-container")!.firstElementChild;
    expect(tiles).toHaveAttribute("aria-hidden", "true");
    expect(tiles?.children).toHaveLength(4);
    expect(tiles!.compareDocumentPosition(plot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the marker the loading state is recognised by", () => {
    const { container } = render(<PhenotypeSkeleton />);
    expect(container.querySelector("[data-phenotype-page-loading='true']")).toBeInTheDocument();
  });
});
