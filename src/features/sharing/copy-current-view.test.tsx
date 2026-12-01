import { Profiler } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CopyCurrentView } from "./copy-current-view";

describe("Copy current view", () => {
  it("builds at click time and copies a same-origin link without touching history", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    let selected = "1:100:A:G";
    render(<CopyCurrentView buildHref={() => `/datasets/clsa/pheno/t?focus=${selected}`} />);
    selected = "1:200:C:T";
    const push = vi.spyOn(history, "pushState"), replace = vi.spyOn(history, "replaceState");
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${location.origin}/datasets/clsa/pheno/t?focus=1:200:C:T`));
    expect(screen.getByRole("status")).toHaveTextContent("Link copied");
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([undefined, { writeText: () => Promise.reject(new Error("permission denied")) }])("offers a selected link when clipboard access fails (%s)", async (clipboard) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    render(<CopyCurrentView buildHref={() => "/region/t/1%3A100-2000?view=1&selected=none"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    const input = await screen.findByRole("textbox", { name: "Link to this view" });
    expect(input).toHaveValue(`${location.origin}/region/t/1%3A100-2000?view=1&selected=none`);
    await waitFor(() => expect(input).toHaveFocus());
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    expect((input as HTMLInputElement).selectionEnd).toBe((input as HTMLInputElement).value.length);
    expect(screen.getByRole("status")).toHaveTextContent("Select and copy");
  });

  it("refuses an external URL supplied by an invalid view builder", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<CopyCurrentView buildHref={() => "//other.example/private"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    expect(screen.getByRole("status")).toHaveTextContent("could not be shared");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("clears a stale fallback input if a later copy attempt throws or becomes invalid", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    let shouldThrow = false;
    render(<CopyCurrentView buildHref={() => { if (shouldThrow) throw new Error("loading"); return "/region/t/1%3A1-100"; }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    expect(await screen.findByRole("textbox", { name: "Link to this view" })).toBeInTheDocument();

    shouldThrow = true;
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    expect(screen.queryByRole("textbox", { name: "Link to this view" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("could not be shared");
  });

  it("resets a stale fallback when buildHref changes to a different link and supports clean close", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const { rerender } = render(<CopyCurrentView buildHref={() => "/region/t/1%3A1-100"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    const input = await screen.findByRole("textbox", { name: "Link to this view" });
    expect(input).toBeInTheDocument();

    // Same URL in a fresh callback keeps the fallback open.
    rerender(<CopyCurrentView buildHref={() => "/region/t/1%3A1-100"} />);
    expect(screen.getByRole("textbox", { name: "Link to this view" })).toBeInTheDocument();

    // A different URL resets the stale fallback.
    rerender(<CopyCurrentView buildHref={() => "/region/t/1%3A200-300"} />);
    expect(screen.queryByRole("textbox", { name: "Link to this view" })).not.toBeInTheDocument();

    // Reopening and pressing Escape closes cleanly and returns focus to the Copy button.
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    const reopened = await screen.findByRole("textbox", { name: "Link to this view" });
    fireEvent.keyDown(reopened, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Link to this view" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy current view" })).toHaveFocus();
  });

  it("re-announces cleanly on repeated copy clicks inside a persistent live region", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<CopyCurrentView buildHref={() => "/pheno/t"} />);
    const status = screen.getByRole("status");
    const button = screen.getByRole("button", { name: "Copy current view" });

    fireEvent.click(button);
    await waitFor(() => expect(status).toHaveTextContent("Link copied"));
    const firstChild = status.firstElementChild;

    fireEvent.click(button);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(status).toHaveTextContent("Link copied"));
    expect(status.firstElementChild).not.toBe(firstChild);
    expect(screen.getByRole("status")).toBe(status);
  });

  it("does not synchronously double-render or invoke buildHref during render with inline arrow props", () => {
    const onRender = vi.fn();
    const calls = vi.fn(() => "/pheno/t");
    const { rerender } = render(
      <Profiler id="copy-view" onRender={onRender}>
        <CopyCurrentView buildHref={() => calls()} />
      </Profiler>,
    );
    expect(onRender).toHaveBeenCalledTimes(1);
    expect(calls).not.toHaveBeenCalled();

    rerender(
      <Profiler id="copy-view" onRender={onRender}>
        <CopyCurrentView buildHref={() => calls()} />
      </Profiler>,
    );
    rerender(
      <Profiler id="copy-view" onRender={onRender}>
        <CopyCurrentView buildHref={() => calls()} />
      </Profiler>,
    );
    expect(onRender).toHaveBeenCalledTimes(3);
    expect(calls).not.toHaveBeenCalled();
  });

  it("clears a stale Link copied status once the explorer view URL changes", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { rerender } = render(<CopyCurrentView buildHref={() => "/region/t/1%3A1-100"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Link copied"));

    // Same URL in a fresh inline callback keeps the confirmation.
    rerender(<CopyCurrentView buildHref={() => "/region/t/1%3A1-100"} />);
    expect(screen.getByRole("status")).toHaveTextContent("Link copied");

    // Changing the view URL clears the stale confirmation.
    rerender(<CopyCurrentView buildHref={() => "/region/t/1%3A200-300"} />);
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("ignores stale clipboard rejection when the explorer view changes while clipboard access is pending", async () => {
    let rejectWrite!: (reason: Error) => void;
    const writeText = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectWrite = reject; }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const { rerender } = render(<CopyCurrentView buildHref={() => "/region/t/1%3A1-100"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/region/t/1%3A1-100`);

    // User pans/filters to a new view before the clipboard permission prompt rejects.
    rerender(<CopyCurrentView buildHref={() => "/region/t/1%3A500-900"} />);

    await act(async () => {
      rejectWrite(new Error("permission denied"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("textbox", { name: "Link to this view" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByRole("button", { name: "Copy current view" })).not.toHaveAttribute("aria-disabled");
  });

  it("omits trailing horizontal gap while the live status region is empty so the button aligns flush right", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { container } = render(<CopyCurrentView buildHref={() => "/pheno/t"} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper).not.toHaveClass("gap-x-3");
    expect(screen.getByRole("status")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Link copied"));
    expect(wrapper).toHaveClass("gap-x-3");
  });

  it("supports a serializable href prop and exposes a >=24px (min-h-6) fallback Close button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { rerender } = render(<CopyCurrentView href="/pheno/250.2?view=1&plot=qq&qqRank=all-maf%3A1" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/pheno/250.2?view=1&plot=qq&qqRank=all-maf%3A1`),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Link copied");

    // Updating the href prop resets stale copy status.
    rerender(<CopyCurrentView href="/pheno/250.2?view=1&plot=qq&qqRank=all-maf%3A2" />);
    expect(screen.getByRole("status")).toHaveTextContent("");

    // Fallback Close button meets WCAG 2.5.8 minimum height (>=24px / min-h-6).
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    const closeBtn = await screen.findByRole("button", { name: "Close" });
    expect(closeBtn).toHaveClass("min-h-6");
  });
});
