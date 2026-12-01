import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { GlobalSearchBox } from "./search-box";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

describe("all-datasets search form", () => {
  it("waits for explicit submission and encodes a trimmed query", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="" />);
    await user.type(screen.getByRole("searchbox"), "  type 2 diabetes  ");
    expect(router.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Search datasets" }));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/search?q=type+2+diabetes", { scroll: false });
  });

  it("submits with Enter without opening a single study directly", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="" />);
    await user.type(screen.getByRole("searchbox"), "TCF7L2{Enter}");
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/search?q=TCF7L2", { scroll: false });
  });

  it("keeps an invalid query out of navigation and describes the error on the input", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="" />);
    await user.type(screen.getByRole("searchbox"), " a ");
    await user.click(screen.getByRole("button", { name: "Search datasets" }));
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Type at least 2 characters.");
    expect(screen.getByRole("searchbox")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("searchbox")).toHaveAccessibleDescription("Type at least 2 characters.");
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("retries the current search when it is submitted again", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="TCF7L2" />);
    await user.click(screen.getByRole("button", { name: "Search datasets" }));
    expect(router.refresh).toHaveBeenCalledExactlyOnceWith();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("clears the draft and returns to the directory on an empty submission", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="TCF7L2" />);
    await user.click(screen.getByRole("button", { name: "Clear query" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(router.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Search datasets" }));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/search", { scroll: false });
  });

  it("restores the URL query and clears draft errors when navigation changes it", () => {
    const { rerender } = render(<GlobalSearchBox initialQuery="TCF7L2" />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "x" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    rerender(<GlobalSearchBox initialQuery="rs7903146" />);
    expect(screen.getByRole("searchbox")).toHaveValue("rs7903146");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an initial URL error once without duplicating it on invalid client resubmission", async () => {
    const user = userEvent.setup();
    render(<GlobalSearchBox initialQuery="a" initialError="Type at least 2 characters." />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("searchbox")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("searchbox")).toHaveAccessibleDescription("Type at least 2 characters.");

    await user.click(screen.getByRole("button", { name: "Search datasets" }));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(router.push).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Clear query" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
