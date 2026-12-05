// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChannelPaneButton } from "../app/ChannelPaneButton";

const mock = vi.hoisted(() => ({
  supported: true,
  replace: false,
  pointer: vi.fn(),
}));

vi.mock("@omnyo/plugin-sdk/app", async (original) => {
  const sdk = await original<typeof import("@omnyo/plugin-sdk/app")>();

  return {
    ...sdk,
    experimental_usePaneContentDrag: (
      options: Parameters<typeof sdk.experimental_usePaneContentDrag>[0],
    ) => ({
      ...sdk.experimental_usePaneContentDrag(options),
      canOpenBeside: mock.supported,
      openBesideLabel: mock.replace ? "Replace this chat" : "Open beside",
      onPointerDown: mock.supported ? mock.pointer : undefined,
    }),
  };
});

beforeEach(() => {
  mock.supported = true;
  mock.replace = false;
  mock.pointer.mockClear();
});

afterEach(cleanup);

function mount() {
  const click = vi.fn();
  const pointer = vi.fn();

  const slot = renderSlot(
    {
      component: () => (
        <ChannelPaneButton
          type="button"
          channelId="channel-one"
          paneTitle="General"
          onClick={click}
          onPointerDown={pointer}
        >
          General
        </ChannelPaneButton>
      ),
    },
    {},
  );

  return {
    slot,
    click,
    pointer,
    button: screen.getByRole("button", { name: "General" }),
  };
}

it.each(["metaKey", "ctrlKey"])(
  "preserves the primary click and opens beside on %s",
  (modifier) => {
    const { slot, click, pointer, button } = mount();
    fireEvent.pointerDown(button, { button: 0 });
    expect(pointer).toHaveBeenCalledTimes(1);
    expect(mock.pointer).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(click).toHaveBeenCalledTimes(1);
    fireEvent.click(button, { [modifier]: true });
    expect(click).toHaveBeenCalledTimes(1);
    expect(slot.navigateCalls).toEqual([
      {
        method: "experimental_openPaneBeside",
        options: {
          panelPath: "chat",
          subPath: "c/channel-one",
          title: "General",
        },
      },
    ]);
  },
);

it("uses the host replacement label without changing the destination", async () => {
  mock.replace = true;
  const { slot, button } = mount();
  fireEvent.contextMenu(button);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Replace this chat" }),
  );
  expect(slot.navigateCalls.at(-1)).toMatchObject({
    method: "experimental_openPaneBeside",
    options: { subPath: "c/channel-one" },
  });
});

it("keeps ordinary navigation and no pane menu when the host cannot split", () => {
  mock.supported = false;
  const { slot, click, button } = mount();
  fireEvent.click(button, { metaKey: true });
  fireEvent.pointerDown(button, { button: 0 });
  fireEvent.contextMenu(button);
  expect(click).toHaveBeenCalledTimes(1);
  expect(mock.pointer).not.toHaveBeenCalled();
  expect(slot.navigateCalls).toEqual([]);
  expect(screen.queryByRole("menuitem")).toBeNull();
});
