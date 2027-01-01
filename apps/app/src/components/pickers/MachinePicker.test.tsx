// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { ReactElement } from "react";
import type { Host } from "@omnyo/domain";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachinePickerUI } from "./MachinePicker";
import { expectNonmodalPicker } from "@/test/nonmodal-picker";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";

const HOUR_MS = 60 * 60 * 1000;

const thisMachine = makeHost({
  id: "host_local",
  name: "MacBook Pro",
});

const studio = makeHost({
  ...thisMachine,
  id: "host_studio",
  name: "Mac Studio",
  platform: "darwin",
});

const devVm = makeHost({
  ...thisMachine,
  id: "host_vm",
  name: "dev-vm",
  status: "disconnected",
  lastSeenAt: Date.now() - 2 * HOUR_MS,
});

const manyHosts = [
  thisMachine,
  studio,
  devVm,
  makeHost({ ...thisMachine, id: "host_build", name: "Build server" }),
  makeHost({ ...thisMachine, id: "host_office", name: "Office Mac Studio" }),
  makeHost({ ...thisMachine, id: "host_travel", name: "Travel laptop" }),
] as const;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPicker(element: ReactElement) {
  return render(element, { wrapper: TooltipProvider });
}

function renderMachineMenu(overrides?: {
  hosts?: readonly Host[];
  selectedHostId?: string | null;
  onChange?: (hostId: string) => void;
  machineProviders?: readonly MachineProviderPresentation[];
}) {
  renderPicker(
    <MachinePickerUI
      hosts={overrides?.hosts ?? [thisMachine, studio, devVm]}
      localDaemonHostId={thisMachine.id}
      primaryHostId={thisMachine.id}
      selectedHostId={overrides?.selectedHostId ?? thisMachine.id}
      onChange={overrides?.onChange ?? vi.fn()}
      modal={false}
      machineProviders={overrides?.machineProviders}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Machine" }));
}

describe("MachinePickerUI", () => {
  it("shows an explicit choice and lets a projectless chat return to automatic", () => {
    const onChange = vi.fn();
    renderPicker(
      <MachinePickerUI
        hosts={[thisMachine, studio]}
        localDaemonHostId={thisMachine.id}
        primaryHostId={thisMachine.id}
        selectedHostId={studio.id}
        onChange={vi.fn()}
        machineRouting={{ choice: "explicit", hostName: studio.name, onChange }}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Machine" });
    expect(trigger.textContent).toContain("only");
    fireEvent.click(trigger);
    expect(
      screen.getByRole("radio", { name: "Mac Studio only", checked: true }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Automatic" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("default");
  });

  it("keeps the page interactive and closes when focus leaves", async () => {
    renderPicker(
      <MachinePickerUI
        hosts={[thisMachine, studio]}
        localDaemonHostId={thisMachine.id}
        primaryHostId={thisMachine.id}
        selectedHostId={thisMachine.id}
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Machine" });
    await expectNonmodalPicker({
      trigger,
      open: () => fireEvent.click(trigger),
      content: () => screen.queryByText("Mac Studio"),
    });
  });

  it("shows search only when there are more than five machines", () => {
    const result = renderPicker(
      <MachinePickerUI
        hosts={manyHosts.slice(0, 5)}
        localDaemonHostId={thisMachine.id}
        primaryHostId={thisMachine.id}
        selectedHostId={thisMachine.id}
        onChange={vi.fn()}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Machine" }));

    expect(
      screen.queryByRole("combobox", { name: "Search machines" }),
    ).toBeNull();

    result.rerender(
      <MachinePickerUI
        hosts={manyHosts}
        localDaemonHostId={thisMachine.id}
        primaryHostId={thisMachine.id}
        selectedHostId={thisMachine.id}
        onChange={vi.fn()}
        modal={false}
      />,
    );

    expect(
      screen.getByRole("combobox", { name: "Search machines" }),
    ).toBeTruthy();
  });

  it("fuzzy-searches machine names and host ids, then resets after selection", () => {
    const onChange = vi.fn();
    renderMachineMenu({ hosts: manyHosts, onChange });
    const search = screen.getByRole("combobox", { name: "Search machines" });

    fireEvent.change(search, { target: { value: "OMS" } });
    expect(screen.queryByRole("option", { name: /^Mac Studio$/u })).toBeNull();
    expect(
      screen.getByRole("option", { name: /Office Mac Studio/u }),
    ).toBeTruthy();

    fireEvent.change(search, { target: { value: "host_travel" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("host_travel");

    fireEvent.click(screen.getByRole("button", { name: "Machine" }));
    expect(
      screen.getByRole<HTMLInputElement>("combobox", {
        name: "Search machines",
      }).value,
    ).toBe("");
  });

  it("shows an empty result and returns the results viewport to the top", () => {
    renderMachineMenu({
      hosts: Array.from({ length: 20 }, (_, index) => ({
        ...thisMachine,
        id: `host_${index}`,
        name: `Machine ${index}`,
      })),
    });

    const dialog = screen.getByRole("dialog", { name: "Machine" });
    expect(dialog.className).toContain(
      "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))]",
    );
    expect(dialog.className).toContain("overflow-hidden");

    const list = document.querySelector<HTMLElement>("[cmdk-list]");
    expect(list).not.toBeNull();
    expect(list?.className).toContain("overflow-y-auto");
    expect(list?.className).toContain("overscroll-contain");

    if (list === null) return;
    list.scrollTop = 120;
    fireEvent.change(
      screen.getByRole("combobox", { name: "Search machines" }),
      { target: { value: "missing" } },
    );
    expect(list.scrollTop).toBe(0);
    expect(screen.getByText("No machines match “missing”")).toBeTruthy();
  });

  it("names the selected machine in the trigger and badges this machine in the menu", () => {
    renderMachineMenu({ selectedHostId: studio.id });

    expect(
      screen.getByRole("button", { name: "Machine" }).textContent,
    ).toContain("Mac Studio");
    expect(
      screen
        .getByRole("button", { name: "Machine" })
        .querySelectorAll('[data-platform="darwin"]'),
    ).toHaveLength(1);
    expect(screen.getByText("this machine")).toBeTruthy();
  });

  it("emits the picked machine's host id", () => {
    const onChange = vi.fn();
    renderMachineMenu({ onChange });

    fireEvent.click(screen.getByRole("option", { name: /Mac Studio/u }));
    expect(onChange).toHaveBeenCalledWith(studio.id);
  });

  it("disables an offline machine and shows when it was last seen", () => {
    renderMachineMenu();

    const offlineItem = screen.getByRole("option", { name: /dev-vm/u });
    expect(offlineItem.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/last seen 2h ago/u)).toBeTruthy();
  });

  it("falls back to the primary host when the selected host is unknown", () => {
    renderMachineMenu({ selectedHostId: "host_gone" });

    expect(
      screen.getByRole("button", { name: "Machine" }).textContent,
    ).toContain("MacBook Pro");
  });

  it("includes provider-made hosts in machine pickers", () => {
    const modalHost = makeHost({
      id: "host_modal",
      name: "Modal sandbox 3f9a",
      type: "ephemeral",
      machineProviderId: "modal-sandbox",
    });

    renderMachineMenu({
      hosts: [thisMachine, studio, modalHost],
      selectedHostId: modalHost.id,
      machineProviders: [
        {
          id: "modal-sandbox",
          displayName: "Modal Sandbox",
          icon: "Cloud",
          logoUrl: null,
        },
      ],
    });

    expect(screen.getAllByText("Modal sandbox 3f9a")).toHaveLength(2);
    const trigger = screen.getByRole("button", { name: "Machine" });
    expect(trigger.querySelector('[data-icon="Cloud"]')).not.toBeNull();
    expect(trigger.querySelector('[data-icon="Laptop"]')).toBeNull();
    expect(screen.queryByText("Modal Sandbox")).toBeNull();
  });
});
