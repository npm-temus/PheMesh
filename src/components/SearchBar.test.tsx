import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), pathname: undefined as string | undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push, replace: navigation.replace }),
  usePathname: () => navigation.pathname ?? window.location.pathname,
}));

import SearchBar from "@/components/SearchBar";
import { DatasetProvider } from "@/components/DatasetProvider";

const WEIGHT_HREF = "/region/fan21_weight_value/15%3A48000000-48300000?ancestry=all-mega&focus=15%3A48134287%3AA%3AG";
const HIP_HREF = "/region/fan14_hip_value/15%3A48000000-48300000?ancestry=all-mega&focus=15%3A48134287%3AA%3AG";
const LOCUS = [
  { type: "locus", value: "fan21_weight_value|15:48000000-48300000", label: "Body Weight", sublabel: "chr15:48,000,000-48,300,000 · p 4.2e-26 (All-mega) · SLC24A5", href: WEIGHT_HREF },
  { type: "locus", value: "fan14_hip_value|15:48000000-48300000", label: "Hip circumference", sublabel: "chr15:48,000,000-48,300,000 · p 4.2e-17 (All-mega) · SLC24A5", href: HIP_HREF },
];
const DOMAIN = [
  { type: "domain", value: "Anthropometry", label: "Anthropometry", sublabel: "9 phenotypes", href: "/phenotypes?cat=Anthropometry" },
];
const GENE = { type: "gene", value: "HBB", label: "HBB", sublabel: "chr11" };
const RSID = { type: "variant", value: "11:5226943:C:T", label: "rs33950507", sublabel: "11:5226943:C:T" };
const LOCUS_TEXT = "chr15:48.0-48.3Mb";

const fetchMock = vi.fn();
/** What the autocomplete route answers; a fresh Response per call, since a body is read once. */
const answer = (rows: unknown[]) => fetchMock.mockImplementation(async () => Response.json({ suggestions: rows }));

const box = () => screen.getByRole("combobox");
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
/** Lets the debounce, the request and the promise chain behind it run, under fake timers. */
const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  navigation.pathname = undefined;
  vi.stubGlobal("fetch", fetchMock);
  answer([]);
});

describe("SearchBar context changes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("supports catalog-local search without fetching additive suggestions", async () => {
    const onSearch = vi.fn();
    render(<SearchBar suggestionScope="trait" suggestionsEnabled={false} onSearch={onSearch} />);
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "Smoking" } });
    await settle(250);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSearch).toHaveBeenCalledExactlyOnceWith("Smoking");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("removes old rows and keyboard selection when the suggestion scope changes", async () => {
    answer([GENE]);
    const { rerender } = render(<SearchBar suggestionScope="gene" />);
    type("HBB");
    await settle(200);
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(box()).toHaveAttribute("aria-activedescendant");

    answer([]);
    rerender(<SearchBar suggestionScope="trait" />);
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(box()).not.toHaveAttribute("aria-activedescendant");
    enter();
    expect(navigation.push).not.toHaveBeenCalled();
    await settle(0);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?q=HBB");
    expect(fetchMock.mock.lastCall?.[0]).toContain("scope=trait");
  });

  it("aborts an old provider's pending request and ignores its late answer after switching datasets", async () => {
    navigation.pathname = "/datasets/ukb-topmed";
    let finishOld!: (response: Response) => void;
    let oldSignal!: AbortSignal;
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      oldSignal = init.signal!;
      return new Promise<Response>((resolve) => { finishOld = resolve; });
    });
    const { rerender } = render(<DatasetProvider><SearchBar /></DatasetProvider>);
    type("HBB");
    await settle(200);
    expect(fetchMock.mock.lastCall?.[0]).toContain("/api/datasets/ukb-topmed/search/autocomplete");

    navigation.pathname = "/datasets/ukb-saige";
    answer([{ ...GENE, label: "New study HBB" }]);
    rerender(<DatasetProvider><SearchBar /></DatasetProvider>);
    expect(oldSignal.aborted).toBe(true);
    expect(screen.queryByRole("option")).not.toBeInTheDocument();

    // Reopening suggestions fetches from the new dataset and never shows the old study's late answer.
    fireEvent.focus(box());
    await settle(200);
    expect(screen.getByRole("option")).toHaveTextContent("New study HBB");
    expect(fetchMock.mock.lastCall?.[0]).toContain("/api/datasets/ukb-saige/search/autocomplete");

    await act(async () => { finishOld(Response.json({ suggestions: [{ ...GENE, label: "Old study HBB" }] })); });
    expect(screen.getByRole("option")).toHaveTextContent("New study HBB");
    expect(screen.queryByText("Old study HBB")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("removes the previous dataset's rows before resolving Enter in the selected dataset", async () => {
    window.history.replaceState({}, "", "/datasets/ukb-topmed");
    answer([{ ...GENE, href: "/datasets/ukb-topmed/gene/HBB" }]);
    const { rerender } = render(<DatasetProvider><SearchBar /></DatasetProvider>);
    type("HBB");
    await settle(200);
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(screen.getByRole("option")).toBeInTheDocument();

    window.history.replaceState({}, "", "/datasets/ukb-saige");
    answer([{ ...GENE, href: "/datasets/ukb-saige/gene/HBB" }]);
    rerender(<DatasetProvider><SearchBar /></DatasetProvider>);
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(box()).not.toHaveAttribute("aria-activedescendant");
    enter();
    expect(navigation.push).not.toHaveBeenCalled();
    await settle(0);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/datasets/ukb-saige/gene/HBB", undefined);
    expect(fetchMock.mock.lastCall?.[0]).toContain("/api/datasets/ukb-saige/search/autocomplete");
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SearchBar rows that carry their own destination", () => {
  it("opens a locus row's regional plot and leaves what was typed alone", async () => {
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    fireEvent.click(await screen.findByRole("option", { name: /Hip circumference/ }));
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(HIP_HREF);
    expect(box()).toHaveValue(LOCUS_TEXT);
  });

  it("opens a domain row's filtered phenotype list", async () => {
    answer(DOMAIN);
    render(<SearchBar />);
    type("anthro");
    fireEvent.click(await screen.findByRole("option", { name: /Anthropometry/ }));
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?cat=Anthropometry");
  });

  it.each([
    "//evil.com/x",
    "/\\evil.com",
    "https://evil.com/",
    "javascript:alert(1)",
    "region/relative",
  ])("will not follow %j, and falls back to the phenotype list", async (href) => {
    answer([{ ...LOCUS[0], href }]);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    fireEvent.click(await screen.findByRole("option", { name: /Body Weight/ }));
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?q=Body+Weight");
  });

  it.each([
    [{ type: "trait", value: "fan31_bmi", label: "BMI", sublabel: "Anthropometry" }, "/pheno/fan31_bmi"],
    [{ type: "gene", value: "HBB", label: "HBB", sublabel: "chr11" }, "/gene/HBB"],
    [{ type: "variant", value: "11:5226943:C:T", label: "rs33950507", sublabel: "11:5226943:C:T" }, "/variant/11%3A5226943%3AC%3AT"],
  ])("still routes %j by its value, and shows what was chosen", async (row, destination) => {
    answer([row]);
    render(<SearchBar />);
    type("bm");
    fireEvent.click(await screen.findByRole("option"));
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(destination);
    expect(box()).toHaveValue(row.label);
  });
});

describe("Enter with nothing highlighted", () => {
  it("opens the strongest phenotype of a locus whose rows are on screen", async () => {
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    await screen.findByRole("option", { name: /Body Weight/ });
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(WEIGHT_HREF);
  });

  it("opens a domain typed in full, but not one only partly typed", async () => {
    answer(DOMAIN);
    render(<SearchBar />);
    type("anthro");
    await screen.findByRole("option", { name: /Anthropometry/ });
    enter();
    // `anthro` is not the domain's name: the list's text search finds it (it matches the domain too).
    expect(navigation.push).toHaveBeenLastCalledWith("/phenotypes?q=anthro");

    navigation.push.mockClear();
    type("anthropometry");
    await screen.findByRole("option", { name: /Anthropometry/ });
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?cat=Anthropometry");
  });

  it("goes to the variant page for a full variant id, without asking the server", () => {
    vi.useFakeTimers();
    render(<SearchBar />);
    type("1-12345-A-G");
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/variant/1%3A12345%3AA%3AG");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["HBB", GENE, "/gene/HBB"],
    [" hbb ", GENE, "/gene/HBB"],
    ["rs33950507", RSID, "/variant/11%3A5226943%3AC%3AT"],
    ["RS33950507", RSID, "/variant/11%3A5226943%3AC%3AT"],
    ["HBB", { ...GENE, href: "/datasets/ukb-topmed/gene/HBB" }, "/datasets/ukb-topmed/gene/HBB"],
  ])("opens the exact %s match after suggestions have loaded", async (text, row, href) => {
    answer([row]);
    render(<SearchBar />);
    type(text);
    await screen.findByRole("option");
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(href);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["HB", GENE],
    ["rs3395", RSID],
    ["blood", { type: "trait", value: "blood", label: "blood", sublabel: null }],
  ])("keeps %s as a phenotype search when there is no exact gene or variant", async (text, row) => {
    answer([row]);
    render(<SearchBar />);
    type(text);
    await screen.findByRole("option");
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/phenotypes?q=${text}`);
  });

  it("leaves an `onSearch` caller to do its own thing, whatever the text is", () => {
    const onSearch = vi.fn();
    render(<SearchBar onSearch={onSearch} suggestionScope="trait" />);
    type(LOCUS_TEXT);
    enter();
    expect(onSearch).toHaveBeenCalledExactlyOnceWith(LOCUS_TEXT);
    expect(navigation.push).not.toHaveBeenCalled();
  });
});

describe("Enter before suggestions have arrived", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("asks at once rather than after the 200 ms debounce, and opens the first row once", async () => {
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    expect(navigation.push).not.toHaveBeenCalled();

    await settle(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(WEIGHT_HREF);

    // The debounce that would have fired is gone, and nothing pushes a second time.
    await settle(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["HBB", GENE, "/gene/HBB"],
    ["rs33950507", RSID, "/variant/11%3A5226943%3AC%3AT"],
  ])("resolves an exact %s submitted inside the debounce", async (text, row, href) => {
    answer([row]);
    render(<SearchBar />);
    type(text);
    enter();
    expect(navigation.push).not.toHaveBeenCalled();
    await settle(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(href);
  });

  it("ignores a superseded in-flight response and resolves the submitted gene once", async () => {
    let finish!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    fetchMock.mockImplementation(async () => Response.json({ suggestions: [GENE] }));
    render(<SearchBar />);
    type("HB");
    await settle(200);
    type("HBB");
    enter();
    await settle(0);
    await act(async () => { finish(Response.json({ suggestions: [] })); });
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/gene/HBB");
  });

  it("reuses an identical in-flight fetch on Enter without aborting or restarting it", async () => {
    let finish!: (response: Response) => void;
    let signal!: AbortSignal;
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise<Response>((resolve) => { finish = resolve; });
    });
    render(<SearchBar />);
    type("HBB");
    await settle(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    enter();
    await settle(0);
    expect(signal.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => { finish(Response.json({ suggestions: [GENE] })); });
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/gene/HBB");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending exact gene navigation when the text changes", async () => {
    answer([GENE]);
    render(<SearchBar />);
    type("HBB");
    enter();
    type("HBD");
    await settle(1000);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("cancels a pending navigation when the caller supplies a new query", async () => {
    answer([GENE]);
    const { rerender } = render(<SearchBar initialQuery="HBB" />);
    enter();
    rerender(<SearchBar initialQuery="HBD" />);
    await settle(1000);
    expect(box()).toHaveValue("HBD");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("uses the phenotype search when a submitted gene prefix has no exact match", async () => {
    answer([GENE]);
    render(<SearchBar />);
    type("HB");
    enter();
    await settle(0);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?q=HB");
  });

  it("does not push twice for a second Enter", async () => {
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    enter();
    await settle(1000);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(WEIGHT_HREF);
  });

  it("is cancelled by typing on, so a stale answer cannot take the reader away", async () => {
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    type(`${LOCUS_TEXT}0`);
    await settle(1000);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("stays cancelled when the reader types on and then back to the same text", async () => {
    // The sharper case: the pending text would match again, and an Enter nobody repeated would fire.
    answer(LOCUS);
    render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    type(`${LOCUS_TEXT}0`);
    type(LOCUS_TEXT);
    await settle(1000);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("does not navigate once the search box is gone", async () => {
    answer(LOCUS);
    const { unmount } = render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    unmount();
    await settle(1000);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("falls back to the phenotype list when the server has no row for it", async () => {
    answer([]);
    render(<SearchBar />);
    type(`unicorn ${LOCUS_TEXT}`);
    enter();
    await settle(0);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/phenotypes?${new URLSearchParams({ q: `unicorn ${LOCUS_TEXT}` }).toString()}`);
  });

  it("cancels a pending Enter lookup when clicking outside the search bar", async () => {
    // 1. Clicking outside during an in-flight Enter fetch aborts it and prevents late navigation.
    let finishInFlight!: (response: Response) => void;
    let inFlightSignal!: AbortSignal;
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      inFlightSignal = init.signal!;
      return new Promise<Response>((resolve) => { finishInFlight = resolve; });
    });

    const first = render(
      <div>
        <SearchBar variant="hero" />
        <button type="button">Outside action</button>
      </div>,
    );
    type("HBB");
    await settle(200);
    enter();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(inFlightSignal.aborted).toBe(false);

    fireEvent.mouseDown(screen.getByRole("button", { name: "Outside action" }));
    expect(inFlightSignal.aborted).toBe(true);

    await act(async () => { finishInFlight(Response.json({ suggestions: [GENE] })); });
    await settle(500);
    expect(navigation.push).not.toHaveBeenCalled();
    first.unmount();

    // 2. Clicking outside right after Enter inside the debounce cancels before fetch fires.
    fetchMock.mockClear();
    answer([GENE]);
    render(
      <div>
        <SearchBar />
        <button type="button">Elsewhere</button>
      </div>,
    );
    type("HBB");
    enter();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Elsewhere" }));
    await settle(1000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("preserves query case in the suggestion cache so rs1 and RS1 do not collide", async () => {
    navigation.pathname = "/datasets/ukb-topmed";
    const rsVariant = {
      type: "variant",
      value: "1:100:A:G",
      label: "rs1",
      sublabel: "UKB TOPMed",
      href: "/datasets/ukb-topmed/variant/1%3A100%3AA%3AG",
    };
    const rs1Gene = {
      type: "gene",
      value: "RS1",
      label: "RS1",
      sublabel: "UKB TOPMed",
      href: "/datasets/ukb-topmed/gene/RS1",
    };
    fetchMock.mockImplementation(async (url: string) => {
      const q = new URL(url, "http://localhost").searchParams.get("q");
      return Response.json({ suggestions: q === "RS1" ? [rs1Gene] : [rsVariant] });
    });

    render(<DatasetProvider><SearchBar /></DatasetProvider>);
    type("rs1");
    await settle(200);
    expect(screen.getByRole("option")).toHaveTextContent("rs1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    type("RS1");
    await settle(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("option")).toHaveTextContent("RS1");
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/datasets/ukb-topmed/gene/RS1", undefined);
  });

  it("falls back the same way when the request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async () => new Response("nope", { status: 500 }));
    render(<SearchBar />);
    type(LOCUS_TEXT);
    enter();
    await settle(0);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/phenotypes?q=${encodeURIComponent(LOCUS_TEXT)}`);
  });
});

describe("SearchBar copy", () => {
  it("names every kind it now searches", () => {
    render(<SearchBar />);
    expect(screen.getByPlaceholderText(/phenotypes, domains, genes, variants, or loci/)).toBeInTheDocument();
  });
});

describe("SearchBar accessibility, contrast, and defensive parsing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("skips a mount fetch when initialQuery is prefilled and the dropdown is closed", async () => {
    answer([GENE]);
    render(<SearchBar initialQuery="HBB" />);
    await settle(500);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(box()).not.toHaveAttribute("aria-controls");

    fireEvent.focus(box());
    await settle(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const listbox = screen.getByRole("listbox");
    expect(box()).toHaveAttribute("aria-controls", listbox.id);
  });

  it("supports Escape reset, ArrowDown reopen, blur close, and proper option attributes", async () => {
    answer([GENE, RSID]);
    const { container } = render(
      <div>
        <SearchBar />
        <button type="button">Outside</button>
      </div>,
    );
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(box()).not.toHaveAttribute("aria-controls");

    type("HBB");
    await settle(200);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    for (const option of options) {
      expect(option).toHaveAttribute("type", "button");
      expect(option).toHaveAttribute("tabindex", "-1");
    }

    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(box()).toHaveAttribute("aria-activedescendant", options[0].id);

    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(box()).not.toHaveAttribute("aria-controls");
    expect(box()).not.toHaveAttribute("aria-activedescendant");

    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(box()).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0].id);

    const outside = screen.getByRole("button", { name: "Outside" });
    fireEvent.blur(box(), { relatedTarget: outside });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("ignores unknown suggestion kinds and deduplicates option keys safely", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    answer([
      { type: "unknown_kind", value: "x", label: "Unknown", sublabel: null },
      GENE,
      { ...GENE, sublabel: "duplicate value row" },
    ]);
    render(<SearchBar />);
    type("HBB");
    await settle(200);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByText("Unknown")).not.toBeInTheDocument();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("uses accessible placeholder, sublabel, and hero focus ring classes", async () => {
    answer([GENE]);
    render(<SearchBar variant="hero" />);
    expect(box().className).toContain("placeholder:text-muted-foreground");
    expect(box().className).toContain("focus:ring-white");
    expect(box().className).not.toContain("focus:ring-white/40");
    type("HBB");
    await settle(200);
    expect(screen.getByText("chr11").className).toContain("text-muted-foreground");
  });

  it("prevents default on listbox mousedown so Safari clicks and scrollbar drags do not blur the input", async () => {
    answer([GENE, RSID]);
    render(<SearchBar />);
    type("HBB");
    await settle(200);
    const listbox = screen.getByRole("listbox");
    const option = screen.getAllByRole("option")[0];

    const listboxEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    listbox.dispatchEvent(listboxEvent);
    expect(listboxEvent.defaultPrevented).toBe(true);

    const optionEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    option.dispatchEvent(optionEvent);
    expect(optionEvent.defaultPrevented).toBe(true);

    fireEvent.click(option);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/gene/HBB");
  });

  it("jumps on Enter for exact rsID tokens inside annotated CLSA/PheWeb variant labels, but not prefixes", async () => {
    const annotated = {
      type: "variant",
      value: "10-112998590-C-T",
      label: "10:112998590 C/T (rs7903146)",
      sublabel: "CLSA",
      href: "/datasets/clsa/variant/10-112998590-C-T",
    };
    const neighbor = {
      type: "variant",
      value: "10-112998591-G-A",
      label: "10:112998591 G/A (rs79031462)",
      sublabel: "CLSA",
      href: "/datasets/clsa/variant/10-112998591-G-A",
    };

    answer([neighbor, annotated]);
    render(<SearchBar />);
    type("RS7903146");
    await settle(200);
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/datasets/clsa/variant/10-112998590-C-T");

    navigation.push.mockClear();
    answer([neighbor]);
    type("rs7903146");
    await settle(200);
    // Clear cache effect by switching query to a prefix that doesn't match the token.
    type("rs790314");
    await settle(200);
    enter();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/phenotypes?q=rs790314");
  });

  it("cancels debounce, in-flight loading, and pending Enter on Escape", async () => {
    // 1. Escape during debounce prevents fetch from firing.
    answer([GENE]);
    const first = render(<SearchBar />);
    type("HBB");
    fireEvent.keyDown(box(), { key: "Escape" });
    await settle(1000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    first.unmount();

    // 2. Escape during in-flight fetch aborts the request and ignores late resolution.
    let finishLoading!: (response: Response) => void;
    let loadingSignal!: AbortSignal;
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      loadingSignal = init.signal!;
      return new Promise<Response>((resolve) => { finishLoading = resolve; });
    });
    const second = render(<SearchBar />);
    type("HBB");
    await settle(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(loadingSignal.aborted).toBe(true);
    await act(async () => { finishLoading(Response.json({ suggestions: [GENE] })); });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    second.unmount();

    // 3. Escape during pending Enter cancels the deferred navigation.
    fetchMock.mockClear();
    answer([GENE]);
    render(<SearchBar />);
    type("HBB");
    enter();
    fireEvent.keyDown(box(), { key: "Escape" });
    await settle(1000);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("scrolls keyboard-active options into view without scrolling on mouse hover", async () => {
    answer([GENE, RSID]);
    render(<SearchBar />);
    type("HBB");
    await settle(200);
    const options = screen.getAllByRole("option");
    const scrollSpies = options.map((option) => {
      const spy = vi.fn();
      option.scrollIntoView = spy;
      return spy;
    });

    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(scrollSpies[0]).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scrollSpies[1]).not.toHaveBeenCalled();

    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(scrollSpies[1]).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });

    fireEvent.mouseEnter(options[0]);
    expect(scrollSpies[0]).toHaveBeenCalledTimes(1);
  });

  it("renders a Clear search button on default variant when non-empty and invokes onSearch('')", async () => {
    const onSearch = vi.fn();
    answer([GENE]);
    const first = render(<SearchBar initialQuery="" onSearch={onSearch} />);
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();

    type("HBB");
    await settle(200);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    const clearButton = screen.getByRole("button", { name: "Clear search" });
    fireEvent.click(clearButton);
    expect(box()).toHaveValue("");
    expect(box()).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
    expect(onSearch).toHaveBeenCalledExactlyOnceWith("");
    first.unmount();

    // Hero variant stays untouched without a clear button overlay.
    render(<SearchBar variant="hero" initialQuery="HBB" />);
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  });

  it("focuses the hero search input on Ctrl+K / Cmd+K outside form controls (not bare `/`) and hides the hint once non-empty", () => {
    const { container } = render(
      <div>
        <SearchBar variant="hero" />
        <input aria-label="Other field" />
        <button type="button">Other action</button>
      </div>,
    );

    const heroInput = box();
    const otherField = screen.getByLabelText("Other field");
    const otherButton = screen.getByRole("button", { name: "Other action" });

    expect(heroInput).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
    expect(container.querySelector("kbd")).toHaveTextContent("Ctrl+K");

    // Bare `/` must NOT steal focus (WCAG 2.1.4 single-character shortcut).
    otherButton.focus();
    fireEvent.keyDown(otherButton, { key: "/" });
    expect(otherButton).toHaveFocus();

    // Pressing Ctrl+K while inside another input must not hijack focus.
    otherField.focus();
    fireEvent.keyDown(otherField, { key: "k", ctrlKey: true });
    expect(otherField).toHaveFocus();

    // Pressing Ctrl+K outside form controls focuses the hero search box.
    otherButton.focus();
    const ctrlK = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    otherButton.dispatchEvent(ctrlK);
    expect(ctrlK.defaultPrevented).toBe(true);
    expect(heroInput).toHaveFocus();

    // Pressing Cmd+K outside form controls also focuses the hero search box.
    otherButton.focus();
    const cmdK = new KeyboardEvent("keydown", { key: "K", metaKey: true, bubbles: true, cancelable: true });
    otherButton.dispatchEvent(cmdK);
    expect(cmdK.defaultPrevented).toBe(true);
    expect(heroInput).toHaveFocus();

    // Once the query is non-empty, the shortcut hint yields to the Search button.
    type("HBB");
    expect(container.querySelector("kbd")).toBeNull();
  });
});
