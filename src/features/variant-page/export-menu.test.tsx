import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import { ExportMenu } from "@/features/variant-page/export-menu";

const items = (onSelect = vi.fn()) => [
  { label: "Results · CSV", onSelect },
  { label: "Results · TSV", onSelect },
];

describe("ExportMenu", () => {
  it("shows the button, and runs the chosen item, when there is no provider", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ExportMenu items={items(onSelect)} />);
    await user.click(screen.getByRole("button", { name: "Export" }));
    await user.click(screen.getByRole("menuitem", { name: "Results · CSV" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("shows the button when exports are enabled", () => {
    render(
      <ExportsEnabledProvider enabled>
        <ExportMenu items={items()} />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
  });

  it("renders nothing at all when exports are switched off", () => {
    const { container } = render(
      <ExportsEnabledProvider enabled={false}>
        <ExportMenu items={items()} />
      </ExportsEnabledProvider>,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("follows the switch while mounted, without leaving an open menu behind", async () => {
    const user = userEvent.setup();
    const view = render(
      <ExportsEnabledProvider enabled>
        <ExportMenu items={items()} />
      </ExportsEnabledProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    view.rerender(
      <ExportsEnabledProvider enabled={false}>
        <ExportMenu items={items()} />
      </ExportsEnabledProvider>,
    );
    expect(view.container).toBeEmptyDOMElement();
    view.rerender(
      <ExportsEnabledProvider enabled>
        <ExportMenu items={items()} />
      </ExportsEnabledProvider>,
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toHaveAttribute("aria-expanded", "false");
  });

  it("disables the button and refuses to open when there are no export items", async () => {
    const user = userEvent.setup();
    render(<ExportMenu items={[]} />);
    const button = screen.getByRole("button", { name: "Export" });
    expect(button).toBeDisabled();
    await user.click(button);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("puts className on the root, so a caller needs no wrapper of its own", () => {
    const { container } = render(<ExportMenu className="ml-auto" label="Plot data" items={items()} />);
    expect(container.firstElementChild).toHaveClass("relative", "ml-auto");
    expect(screen.getByRole("button", { name: "Plot data" })).toBeInTheDocument();
  });

  it("keeps the explanatory note outside role='menu' and associates it via aria-describedby", async () => {
    const user = userEvent.setup();
    render(<ExportMenu items={items()} note="Downloads the full table." />);
    await user.click(screen.getByRole("button", { name: "Export" }));
    const menu = screen.getByRole("menu", { name: "Export" });
    const note = screen.getByText("Downloads the full table.");
    expect(menu).not.toContainElement(note);
    expect(menu).toHaveAttribute("aria-describedby", note.id);
    for (const child of Array.from(menu.children)) {
      expect(child).toHaveAttribute("role", "menuitem");
    }
  });
});
