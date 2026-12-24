// @vitest-environment jsdom

import {
  createRef,
  StrictMode,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  NativeMenuBridgeContext,
} from "@omnyo/shared-ui/context-menu";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import { omnyoDesktopContextMenuRequestSchema } from "@omnyo/desktop-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { ModelPickerMatrix } from "@/components/pickers/ModelPickerMatrix";

type Bridge = NonNullable<
  ComponentProps<typeof NativeMenuBridgeContext.Provider>["value"]
>;

type Request = Parameters<Bridge["show"]>[0];

function renderMenu(
  children: ReactNode,
  { compact = false }: { compact?: boolean } = {},
) {
  const selection = createDeferredPromise<string | null>();
  const show = vi.fn<Bridge["show"]>(() => selection.promise);
  const navigate = vi.fn<Bridge["navigate"]>();
  const reportError = vi.fn<Bridge["reportError"]>();

  render(
    <StrictMode>
      <NativeMenuBridgeContext.Provider value={{ show, navigate, reportError }}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          {children}
        </CompactViewportOverrideProvider>
      </NativeMenuBridgeContext.Provider>
    </StrictMode>,
  );

  return { show, navigate, reportError, selection };
}

function rightClick(name = "Actions") {
  const trigger = screen.getByRole("button", { name });
  fireEvent.contextMenu(trigger, { clientX: 17, clientY: 25 });

  return trigger;
}

function itemWithLabel(request: Request, label: string) {
  const item = request.items.find(
    (candidate) => "label" in candidate && candidate.label === label,
  );

  if (!item || item.type !== "item")
    throw new Error("Native context-menu item not found: " + label);

  return item;
}

afterEach(cleanup);

describe("native context-menu collection", () => {
  it("collects lazy responsive actions in the app tree and routes links", async () => {
    const onOpenChange = vi.fn();

    const { show, navigate, reportError, selection } = renderMenu(
      <ResponsiveContextMenu
        label="Chat actions"
        onOpenChange={onOpenChange}
        renderItems={({ surface }) => {
          expect(surface).toBe("context");

          return (
            <>
              <ContextMenuLabel>Workspace</ContextMenuLabel>
              <ContextMenuItem asChild>
                <a href="/settings/general">
                  <Icon name="Settings" />
                  Settings
                  <ContextMenuShortcut>⌘,</ContextMenuShortcut>
                </a>
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem disabled>Unavailable</ContextMenuItem>
            </>
          );
        }}
      >
        <button type="button">Actions</button>
      </ResponsiveContextMenu>,
    );

    const trigger = rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    expect(
      omnyoDesktopContextMenuRequestSchema.safeParse(request).success,
    ).toBe(true);
    expect(request).toMatchObject({ x: 17, y: 25 });
    expect(request.items).toMatchObject([
      { type: "label", label: "Workspace" },
      { type: "item", label: "Settings", enabled: true },
      { type: "separator" },
      { type: "item", label: "Unavailable", enabled: false },
    ]);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(trigger.getAttribute("data-state")).toBe("open");

    await act(async () =>
      selection.resolve(itemWithLabel(request, "Settings").id),
    );
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/settings/general");
    expect(reportError).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    expect(trigger.getAttribute("data-state")).toBe("closed");
  });

  it("keeps long dynamic labels within the native contract and dispatches their actions", async () => {
    const prefix = "A".repeat(108);
    const title = prefix + "👨‍👩‍👦".repeat(30);
    const choose = vi.fn();

    const { show, selection } = renderMenu(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel>{title}</ContextMenuLabel>
          <ContextMenuItem onSelect={choose}>{title}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    expect(
      omnyoDesktopContextMenuRequestSchema.safeParse(request).success,
    ).toBe(true);
    expect(request.items).toMatchObject([
      { type: "label", label: prefix + "…" },
      { type: "item", label: prefix + "…" },
    ]);
    await act(async () => selection.resolve(request.items[1]!.id));
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it("uses accessible names for icon-only rows and ignores shortcut hints", async () => {
    const { show, selection } = renderMenu(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel aria-label="Workspace">
            <Icon name="Folder" />
          </ContextMenuLabel>
          <ContextMenuSub>
            <ContextMenuSubTrigger aria-label="Preferences">
              <Icon name="Settings" />
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem aria-label="Edit profile">
                <Icon name="Edit" />
                <ContextMenuShortcut>⌘E</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem textValue="Move" aria-label="Move item">
                Longer title
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    expect(
      omnyoDesktopContextMenuRequestSchema.parse(request).items,
    ).toMatchObject([
      { label: "Workspace" },
      {
        label: "Preferences",
        submenu: [{ label: "Edit profile" }, { label: "Move" }],
      },
    ]);
    await act(async () => selection.resolve(null));
  });

  it("keeps submenu items nested and dispatches the chosen radio handler", async () => {
    const change = vi.fn();

    const { show, selection } = renderMenu(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuSub>
            <ContextMenuSubTrigger>Open links</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuRadioGroup value="inside" onValueChange={change}>
                <ContextMenuRadioItem value="inside">
                  In app
                </ContextMenuRadioItem>
                <ContextMenuRadioItem value="outside">
                  In browser
                </ContextMenuRadioItem>
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem>Copy link</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    expect(request.items).toMatchObject([
      {
        label: "Open links",
        submenu: [
          { label: "In app", checked: true, checkKind: "radio" },
          { label: "In browser", checked: false, checkKind: "radio" },
        ],
      },
      { label: "Copy link" },
    ]);
    const submenu = itemWithLabel(request, "Open links").submenu ?? [];
    const selected = itemWithLabel({ items: submenu }, "In browser");

    await act(async () => selection.resolve(selected.id));
    expect(change).toHaveBeenCalledExactlyOnceWith("outside");
  });

  it("honors checkbox changes and closes after a prevented select", async () => {
    const toggle = vi.fn();
    const onOpenChange = vi.fn();

    const { show, selection } = renderMenu(
      <ContextMenu onOpenChange={onOpenChange}>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuCheckboxItem
            checked
            onCheckedChange={toggle}
            onSelect={(event) => event.preventDefault()}
          >
            Include details
          </ContextMenuCheckboxItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    const item = itemWithLabel(request, "Include details");
    expect(item).toMatchObject({ checked: true, checkKind: "checkbox" });

    await act(async () => selection.resolve(item.id));
    expect(toggle).toHaveBeenCalledExactlyOnceWith(false);
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it("reads items after a controlled menu sets its pending target", async () => {
    function ControlledMenu() {
      const [open, setOpen] = useState(false);

      return (
        <ContextMenu open={open} onOpenChange={setOpen}>
          <ContextMenuTrigger asChild>
            <button type="button">Actions</button>
          </ContextMenuTrigger>
          {open && (
            <ContextMenuContent>
              <ContextMenuItem>Selected model</ContextMenuItem>
            </ContextMenuContent>
          )}
        </ContextMenu>
      );
    }

    const { show } = renderMenu(<ControlledMenu />);
    rightClick();
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show.mock.calls[0]?.[0].items).toMatchObject([
      { label: "Selected model" },
    ]);
  });

  it("collects the real model picker’s pending favorite once the trigger opens", async () => {
    const onToggleFavorite = vi.fn();

    const row = {
      key: "model",
      providerId: "provider",
      option: {
        value: "model",
        label: "Example",
        reasoningOptions: [{ value: "medium", label: "Medium" }],
        defaultReasoningLevel: "medium",
        serviceTierOptions: [],
      },
      label: "Example",
      hidden: false,
      selected: false,
      selectable: true,
      landingLevel: "medium",
    } as const;

    const { show, selection } = renderMenu(
      <ModelPickerMatrix
        listRef={createRef<HTMLDivElement>()}
        gridId="models"
        optionId={(index) => "model-" + index}
        activeDescendantId={undefined}
        open
        favorites={null}
        favoriteMenu={{ full: false }}
        allModels={null}
        groups={[
          {
            providerId: "provider",
            label: "Provider",
            icon: undefined,
            installUrl: undefined,
            newChat: false,
            notice: null,
            body: { kind: "rows", rows: [row], more: null },
          },
        ]}
        columns={[{ level: "medium", levels: ["medium"] }]}
        navIndexByKey={new Map([[row.key, 0]])}
        highlightedKey={null}
        cursorVisible={false}
        reasoningValue="medium"
        editing={false}
        isSearching={false}
        isFavoriteCell={() => false}
        onCommit={vi.fn()}
        onToggleMore={vi.fn()}
        onToggleHidden={vi.fn()}
        onToggleFavorite={onToggleFavorite}
        onPointerNavigation={vi.fn()}
      />,
    );

    rightClick("Example, Medium reasoning");
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [[request]] = show.mock.calls;
    expect(request.items).toMatchObject([
      { type: "label", label: "Example · Medium" },
      { type: "item", label: "Add to favorites", enabled: true },
    ]);
    await act(async () =>
      selection.resolve(itemWithLabel(request, "Add to favorites").id),
    );
    expect(onToggleFavorite).toHaveBeenCalledExactlyOnceWith(row, "medium");
  });

  it("reports unsupported direct content without displaying either menu", async () => {
    const { show, reportError } = renderMenu(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label="Color">
          <input aria-label="Search colors" />
          <ContextMenuItem>Default color</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    await waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
    expect(show).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("uses the HTML menu when the caller explicitly opts out", async () => {
    const { show } = renderMenu(
      <ContextMenu nativeMenu={false}>
        <ContextMenuTrigger asChild>
          <button type="button">Actions</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>HTML menu item</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    rightClick();
    expect(
      await screen.findByRole("menuitem", { name: "HTML menu item" }),
    ).toBeTruthy();
    expect(show).not.toHaveBeenCalled();
  });
});
