// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabPill } from "./tab-pill";

afterEach(cleanup);

describe("TabPill", () => {
  it("keeps an icon-only tab reachable by its accessible name", () => {
    render(
      <TabPill
        label="Info"
        ariaLabel="Show thread info panel"
        iconOnly
        leadingVisual={<span aria-hidden>i</span>}
        title="Thread info"
        isActive
        onSelect={vi.fn()}
        closeAction={null}
      />,
    );

    const tab = screen.getByRole("button", { name: "Show thread info panel" });
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Info").classList).toContain("sr-only");
  });

  it("reports the pressed state of an inactive tab", () => {
    render(
      <TabPill
        label="Browser"
        title="Browser"
        isActive={false}
        onSelect={vi.fn()}
        closeAction={null}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "Browser" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("closes a closable tab after a middle click", () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    render(
      <TabPill
        label="Browser"
        title="Browser"
        isActive={false}
        onSelect={onSelect}
        closeAction={{ onClose, closeLabel: "Close Browser" }}
      />,
    );

    fireEvent(
      screen.getByRole("button", { name: "Browser" }),
      new MouseEvent("auxclick", {
        bubbles: true,
        button: 1,
        cancelable: true,
      }),
    );

    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("enlarges the close target for narrow coarse pointers", () => {
    render(
      <TabPill
        label="File preview"
        title="File preview"
        isActive
        onSelect={vi.fn()}
        enlargeCloseTargetOnCoarsePointer
        closeAction={{
          closeLabel: "Close File preview",
          onClose: vi.fn(),
        }}
      />,
    );

    const closeButton = screen.getByRole("button", {
      name: "Close File preview",
    });

    expect(
      closeButton.classList.contains("max-md:pointer-coarse:min-h-9"),
    ).toBe(true);
    expect(
      closeButton.classList.contains("max-md:pointer-coarse:min-w-9"),
    ).toBe(true);
    expect(closeButton.classList.contains("max-md:pointer-coarse:left-0")).toBe(
      true,
    );
    expect(
      closeButton.firstElementChild?.classList.contains(
        "max-md:pointer-coarse:size-7",
      ),
    ).toBe(true);
  });

  it("separates an enlarged coarse-pointer close target from the label", () => {
    render(
      <TabPill
        label="rabbits.md"
        title="rabbits.md"
        isActive
        onSelect={vi.fn()}
        leadingVisual={<span aria-hidden>file</span>}
        enlargeCloseTargetOnCoarsePointer
        closeAction={{
          closeLabel: "Close rabbits.md",
          onClose: vi.fn(),
        }}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "rabbits.md" })
        .classList.contains("max-md:pointer-coarse:pl-3.5"),
    ).toBe(true);
  });

  it("closes from the leading control without selecting the tab", () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    render(
      <TabPill
        label="rabbits.md"
        title="rabbits.md"
        isActive
        onSelect={onSelect}
        compact
        leadingVisual={<span aria-hidden>file</span>}
        enlargeCloseTargetOnCoarsePointer
        closeAction={{
          closeLabel: "Close rabbits.md",
          onClose,
        }}
      />,
    );

    const tab = screen.getByRole("button", { name: "rabbits.md" });
    const close = screen.getByRole("button", { name: "Close rabbits.md" });
    expect(tab.nextElementSibling).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("holds the hover close on an icon-only tab just selected by pointer until the pointer re-enters", () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();

    const renderPill = (isActive: boolean) => (
      <TabPill
        label="zsh"
        ariaLabel="zsh"
        iconOnly
        leadingVisual={<span aria-hidden>t</span>}
        title="zsh"
        isActive={isActive}
        onSelect={onSelect}
        closeAction={{ onClose, closeLabel: "Close zsh" }}
      />
    );

    const view = render(renderPill(false));
    fireEvent.click(screen.getByRole("button", { name: "zsh" }), { detail: 1 });
    expect(onSelect).toHaveBeenCalledOnce();
    view.rerender(renderPill(true));

    const close = screen.getByRole("button", { name: "Close zsh" });
    expect(close.classList).toContain(
      "group-hover/tab-pill:pointer-events-none",
    );
    expect(close.classList).not.toContain(
      "group-hover/tab-pill:pointer-events-auto",
    );
    expect(close.classList).toContain("focus-visible:pointer-events-auto");

    fireEvent.pointerEnter(close.parentElement!);
    expect(close.classList).toContain(
      "group-hover/tab-pill:pointer-events-auto",
    );
    expect(close.classList).not.toContain(
      "group-hover/tab-pill:pointer-events-none",
    );
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("keeps an active icon-only tab's close button inert on touch screens", () => {
    render(
      <TabPill
        label="zsh"
        ariaLabel="zsh"
        iconOnly
        leadingVisual={<span aria-hidden>t</span>}
        title="zsh"
        isActive
        onSelect={vi.fn()}
        closeAction={{ onClose: vi.fn(), closeLabel: "Close zsh" }}
      />,
    );

    const close = screen.getByRole("button", { name: "Close zsh" });
    expect(close.classList).toContain(
      "[@media(hover:none)]:not-focus-visible:pointer-events-none",
    );
    expect(close.classList).toContain(
      "[@media(hover:none)]:not-focus-visible:opacity-0",
    );
    expect(close.classList).toContain("focus-visible:pointer-events-auto");

    const leadingVisual = screen
      .getByRole("button", { name: "zsh" })
      .querySelector("[aria-hidden]")!.parentElement!;

    expect(leadingVisual.classList).toContain(
      "[@media(hover:none)]:opacity-100",
    );
    expect(leadingVisual.classList).not.toContain(
      "[@media(hover:none)]:opacity-0",
    );
  });

  it("keeps a labelled tab's close button visible on touch screens", () => {
    render(
      <TabPill
        label="zsh"
        leadingVisual={<span aria-hidden>t</span>}
        title="zsh"
        isActive
        onSelect={vi.fn()}
        closeAction={{ onClose: vi.fn(), closeLabel: "Close zsh" }}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Close zsh" }).classList,
    ).not.toContain(
      "[@media(hover:none)]:not-focus-visible:pointer-events-none",
    );
  });
});
