import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DatasetProvider } from "./DatasetProvider";
import { DatasetAccessStatus } from "./DatasetSelector";
import { SiteNav } from "./SiteNav";

const navigation = vi.hoisted(() => ({ pathname: "/local", search: "", replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => ({ replace: navigation.replace, refresh: navigation.refresh }),
}));

beforeEach(() => {
  navigation.pathname = "/local";
  navigation.search = "";
  navigation.replace.mockReset();
  navigation.refresh.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); });

const mount = () => render(
  <DatasetProvider><DatasetAccessStatus /><SiteNav /></DatasetProvider>,
);

it("opens the mobile navigation and returns focus to its button on Escape", () => {
  mount();
  const menu = screen.getByRole("button", { name: "Menu" });
  expect(menu).toHaveAttribute("aria-controls", screen.getByRole("navigation", { name: "Site navigation" }).id);
  expect(menu).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  const link = screen.getByRole("link", { name: "Phenotypes" });
  link.focus();
  fireEvent.keyDown(link, { key: "Escape" });
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu).toHaveFocus();
});

it("closes the mobile navigation when the page changes", () => {
  const { rerender } = mount();
  fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "true");
  navigation.pathname = "/about";
  rerender(<DatasetProvider><DatasetAccessStatus /><SiteNav /></DatasetProvider>);
  expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
});

it("labels the local dataset without any sign-in controls", () => {
  mount();
  expect(screen.getByText("Local dataset")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
});

it("labels a public dataset with its genome build", () => {
  navigation.pathname = "/datasets/ukb-topmed";
  mount();
  expect(screen.getByText("Public dataset")).toBeInTheDocument();
  expect(screen.getByText("GRCh38")).toBeInTheDocument();
});

it("shows Search, Compare variant, and About on /search", () => {
  navigation.pathname = "/search";
  mount();
  expect(screen.getByRole("navigation", { name: "Site navigation" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Menu" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search");
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("href", "/variants/compare");
  expect(screen.getByRole("link", { name: "Compare variant" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/about/all");
  expect(screen.getByRole("link", { name: "About" })).not.toHaveAttribute("aria-current");
  for (const name of ["Phenotypes", "Top hits", "Interactions"]) {
    expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  }
});

it.each([true, false])("shows All datasets navigation on / regardless of local mount state (localAvailable=%s)", (localAvailable) => {
  navigation.pathname = "/";
  navigation.search = "q=rs7903146";
  render(
    <DatasetProvider localAvailable={localAvailable}>
      <DatasetAccessStatus />
      <SiteNav />
    </DatasetProvider>,
  );
  expect(screen.getByText("All datasets")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search");
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute(
    "href",
    "/variants/compare?q=rs7903146",
  );
  expect(screen.getByRole("link", { name: "Compare variant" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/about/all");
  expect(screen.getByRole("link", { name: "About" })).not.toHaveAttribute("aria-current");
  for (const name of ["Phenotypes", "Top hits", "Interactions"]) {
    expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  }
});

it("highlights About on /about/all within the All datasets navigation", () => {
  navigation.pathname = "/about/all";
  mount();
  expect(screen.getByText("All datasets")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("href", "/about/all");
  expect(screen.getByRole("link", { name: "About" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search");
  expect(screen.getByRole("link", { name: "Search" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("href", "/variants/compare");
  expect(screen.getByRole("link", { name: "Compare variant" })).not.toHaveAttribute("aria-current");
  for (const name of ["Phenotypes", "Top hits", "Interactions"]) {
    expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  }
});

it("highlights Compare variant on /variants/compare and carries compatible queries across all-datasets tabs", () => {
  navigation.pathname = "/search";
  navigation.search = "q=rs7903146";
  const { rerender } = mount();
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search");
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("href", "/variants/compare?q=rs7903146");

  // Non-variant queries on /search do not carry into /variants/compare.
  navigation.search = "q=TCF7L2";
  rerender(<DatasetProvider><DatasetAccessStatus /><SiteNav /></DatasetProvider>);
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("href", "/variants/compare");

  // Switching from /variants/compare back to Search carries only `?q=`.
  navigation.pathname = "/variants/compare";
  navigation.search = "q=rs7903146&trait=diabetes";
  rerender(<DatasetProvider><DatasetAccessStatus /><SiteNav /></DatasetProvider>);
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Compare variant" })).toHaveAttribute("href", "/variants/compare");
  expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search?q=rs7903146");
  expect(screen.getByRole("link", { name: "Search" })).not.toHaveAttribute("aria-current");
});

it("makes interaction discovery part of the CLSA navigation while preserving source scope", () => {
  navigation.pathname = "/datasets/clsa/interactions/t";
  mount();
  expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions");
  expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("link", { name: "Phenotypes" })).not.toHaveAttribute("aria-current");
});

it.each(["/local", "/datasets/ukb-topmed"])("keeps the ordinary navigation unchanged for %s", (pathname) => {
  navigation.pathname = pathname;
  mount();
  expect(screen.queryByRole("link", { name: "Interactions" })).toBeNull();
});

it("marks the interaction catalog itself as the current page", () => {
  navigation.pathname = "/datasets/clsa/interactions";
  mount();
  expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "page");
});

it("closes the mobile menu on link clicks, Escape on Menu, and outside pointerdown", () => {
  mount();
  const menu = screen.getByRole("button", { name: "Menu" });
  expect(menu.style.outline).toBe("");

  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");

  // Pressing Escape while focused on the Menu button closes it and keeps focus on Menu.
  menu.focus();
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu).toHaveFocus();

  // Outside pointerdown dismisses the open menu.
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  fireEvent.pointerDown(document.body);
  expect(menu).toHaveAttribute("aria-expanded", "false");

  // Clicking a navigation link closes the mobile menu.
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  const phenotypesLink = screen.getByRole("link", { name: "Phenotypes" });
  phenotypesLink.addEventListener("click", (event) => event.preventDefault(), { once: true });
  fireEvent.click(phenotypesLink);
  expect(menu).toHaveAttribute("aria-expanded", "false");
});

it("computes active section routes cleanly for percent-encoded dataset slugs", () => {
  navigation.pathname = "/datasets/ukb%2Dtopmed/phenotypes";
  const { rerender } = mount();
  expect(screen.getByRole("link", { name: "Phenotypes" })).toHaveAttribute("aria-current", "page");

  navigation.pathname = "/datasets/%63lsa/interactions/t";
  rerender(<DatasetProvider><DatasetAccessStatus /><SiteNav /></DatasetProvider>);
  expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "true");
});

it("closes the mobile menu when focus moves outside and ignores Escape when closed", () => {
  render(
    <div>
      <DatasetProvider>
        <DatasetAccessStatus />
        <SiteNav />
      </DatasetProvider>
      <button type="button">Outside target</button>
    </div>,
  );
  const menu = screen.getByRole("button", { name: "Menu" });
  const outside = screen.getByRole("button", { name: "Outside target" });

  // When closed, Escape on an unrelated element must not steal focus to Menu.
  outside.focus();
  fireEvent.keyDown(outside, { key: "Escape" });
  expect(outside).toHaveFocus();
  expect(menu).toHaveAttribute("aria-expanded", "false");

  // When open, moving focus outside the menu closes it.
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  fireEvent.focusIn(outside);
  expect(menu).toHaveAttribute("aria-expanded", "false");
});
