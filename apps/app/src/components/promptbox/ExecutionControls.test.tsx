// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { makeProviderInfo } from "@omnyo/test-helpers/domain-fixtures";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import {
  ExecutionControls,
  type ExecutionControlsProps,
} from "./ExecutionControls";
import { ModelReasoningMenu } from "@/components/pickers/ModelReasoningMenuSplit";
import type { ModelPickerOption } from "@/components/pickers/model-picker-option";

const MEDIUM_ONLY = [{ value: "medium", label: "Medium" }];

const gpt5: ModelPickerOption = {
  value: "gpt-5",
  label: "GPT-5",
  reasoningOptions: MEDIUM_ONLY,
  defaultReasoningLevel: "medium",
  serviceTierOptions: [],
};

function makeExecutionControlsProps(
  providerOnChange?: (value: string) => void,
): ExecutionControlsProps {
  return {
    catalog: {
      providers: [
        makeProviderInfo({ id: "codex", displayName: "Codex" }),
        makeProviderInfo({ id: "claude", displayName: "Claude Code" }),
      ],
      verified: true,
      modelOptions: [gpt5],
    },
    provider: {
      options: [
        { value: "codex", label: "Codex" },
        { value: "claude", label: "Claude Code" },
      ],
      selectedId: "codex",
      onChange: providerOnChange,
      hasMultiple: true,
    },
    model: {
      active: null,
      selected: "gpt-5",
      options: [gpt5],
      moreOptions: [],
      isLoading: false,
      loadFailed: false,
      loadError: null,
      onChange: vi.fn(),
    },
    reasoning: {
      value: "medium",
      options: MEDIUM_ONLY,
      onChange: vi.fn(),
    },
    selection: { onChange: vi.fn() },
  };
}

function renderExecutionControls(
  props: ExecutionControlsProps,
  { compact = false }: { compact?: boolean } = {},
) {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  const config = makeSystemConfig();
  queryClient.setQueryData(systemConfigQueryKey(), {
    ...config,
    generalSettings: { ...config.generalSettings, streamerMode: false },
  });

  return render(
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <TooltipProvider>
        <ExecutionControls {...props} />
      </TooltipProvider>
    </CompactViewportOverrideProvider>,
    { wrapper },
  );
}

beforeAll(() => ModelReasoningMenu.preload());

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExecutionControls", () => {
  it("collapses the model trigger to its icon in a narrow prompt shell", () => {
    renderExecutionControls(makeExecutionControlsProps());

    const trigger = screen.getByRole("button", {
      name: /^Provider, model and reasoning/,
    });

    for (const target of [
      "data-promptbox-compact-label",
      "data-model-trigger-single-label",
      "data-promptbox-compact-chip",
      "data-model-picker-reasoning-same",
    ]) {
      expect(
        trigger.classList.contains(
          `@max-[18rem]/promptbox-shell:[&[data-model-trigger-collapsible]_[${target}]]:hidden`,
        ),
      ).toBe(true);
    }

    expect(trigger.querySelector("[data-model-picker-chevron]")).toBeNull();
  });

  it("collapses a single-label model like GPT-5 with an icon only on desktop and never on compact viewports", () => {
    const ProviderIcon = ({ className }: { className?: string }) => (
      <svg className={className} data-testid="codex-icon" />
    );

    const baseProps = makeExecutionControlsProps();

    const props: ExecutionControlsProps = {
      ...baseProps,
      provider: {
        ...baseProps.provider,
        options: [
          { value: "codex", label: "Codex", icon: ProviderIcon },
          { value: "claude", label: "Claude Code" },
        ],
      },
    };

    const { unmount } = renderExecutionControls(props, { compact: false });

    const desktopTrigger = screen.getByRole("button", {
      name: /^Provider, model and reasoning/,
    });

    expect(desktopTrigger.hasAttribute("data-model-trigger-collapsible")).toBe(
      true,
    );
    expect(
      desktopTrigger.querySelector("[data-model-trigger-single-label]")
        ?.textContent,
    ).toBe("GPT-5");

    for (const target of [
      "data-promptbox-compact-label",
      "data-model-trigger-single-label",
      "data-promptbox-compact-chip",
      "data-model-picker-reasoning-same",
    ]) {
      expect(
        desktopTrigger.classList.contains(
          `@max-[18rem]/promptbox-shell:[&[data-model-trigger-collapsible]_[${target}]]:hidden`,
        ),
      ).toBe(true);
    }

    unmount();

    renderExecutionControls(props, { compact: true });

    const compactTrigger = screen.getByRole("button", {
      name: /^Provider, model and reasoning/,
    });

    expect(compactTrigger.hasAttribute("data-model-trigger-collapsible")).toBe(
      true,
    );
    expect(
      compactTrigger.querySelector("[data-model-trigger-single-label]")
        ?.textContent,
    ).toBe("GPT-5");
    expect(compactTrigger.className).not.toContain(
      "@max-[18rem]/promptbox-shell:",
    );
  });

  it("shows only the locked provider's group when provider changes are locked", () => {
    renderExecutionControls(makeExecutionControlsProps());

    fireEvent.click(
      screen.getByRole("button", {
        name: /^Provider, model and reasoning/,
      }),
    );

    expect(screen.getByRole("rowheader", { name: "Codex" })).not.toBeNull();
    expect(screen.queryByRole("rowheader", { name: "Claude Code" })).toBeNull();
  });

  it("lists every provider as a labelled group when provider changes are allowed", () => {
    renderExecutionControls(makeExecutionControlsProps(vi.fn()));

    fireEvent.click(
      screen.getByRole("button", {
        name: /^Provider, model and reasoning/,
      }),
    );

    expect(screen.getByRole("rowheader", { name: "Codex" })).not.toBeNull();
    expect(
      screen.getByRole("rowheader", { name: "Claude Code" }),
    ).not.toBeNull();
  });

  it("sends a cell click to the selection handler as one tuple", () => {
    const props = makeExecutionControlsProps();
    renderExecutionControls(props);

    fireEvent.click(
      screen.getByRole("button", {
        name: /^Provider, model and reasoning/,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "GPT-5, Medium reasoning" }),
    );

    expect(props.selection.onChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
    });
    expect(props.model.onChange).not.toHaveBeenCalled();
    expect(props.reasoning.onChange).not.toHaveBeenCalled();
  });

  it("keeps showing the known model when model options fail to load", () => {
    const props = makeExecutionControlsProps();
    renderExecutionControls({
      ...props,
      model: {
        ...props.model,
        active: { model: "o4-mini" },
        options: [],
        loadFailed: true,
        loadError: { providerId: "codex", code: "failed", detail: null },
      },
    });

    const trigger = screen.getByRole("button", {
      name: /^Provider, model and reasoning/,
    });

    expect(trigger.textContent).toContain("o4-Mini");
    expect(trigger.textContent).not.toContain("Failed to load models");
  });

  it("offers a model choice when the current provider fails without a selection", () => {
    const props = makeExecutionControlsProps(vi.fn());
    renderExecutionControls({
      ...props,
      model: {
        ...props.model,
        active: null,
        selected: "",
        options: [],
        loadFailed: true,
      },
    });
    expect(
      screen.getByRole("button", { name: /^Provider, model and reasoning/ })
        .textContent,
    ).toContain("Model error · Choose model");
  });

  it("maps disabled fast mode to the explicit default service tier", () => {
    const onServiceTierChange = vi.fn();
    renderExecutionControls({
      ...makeExecutionControlsProps(),
      serviceTier: {
        value: "fast",
        onChange: onServiceTierChange,
        supported: true,
        options: [{ id: "fast", label: "Fast" }],
      },
    });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(speed.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(speed);

    expect(onServiceTierChange).toHaveBeenCalledWith("default");
  });
});
