// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { defaultAppSettings, type AppSettings } from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GeneralSettingsSection,
  PrivacySettingsSection,
} from "@/components/settings/GeneralSettingsPage";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      experimental_usageStatus: vi.fn(),
      experimental_usageConsent: vi.fn(),
      experimental_usagePreview: vi.fn(),
      experimental_eraseUsageAnalytics: vi.fn(),
    },
  },
}));

const INITIAL_USAGE_STATUS = {
  count: {
    choice: "granted",
    effective: true,
    reason: "granted",
    noticeRequired: false,
    attemptedWeek: null,
  },
  product: {
    choice: "unset",
    effective: false,
    reason: "consent-required",
    erasure: "none",
    rawRetentionDays: 30,
  },
} as const;

beforeEach(() => {
  vi.mocked(sdk.system.experimental_usageStatus).mockResolvedValue(
    INITIAL_USAGE_STATUS,
  );
  vi.mocked(sdk.system.experimental_usageConsent).mockResolvedValue({
    status: {
      ...INITIAL_USAGE_STATUS,
      count: {
        ...INITIAL_USAGE_STATUS.count,
        choice: "declined",
        effective: false,
        reason: "declined",
      },
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

function renderSection({
  desktopBrowserAvailable = false,
  onSettingsChange = vi.fn(),
  onManagedBranchPrefixChange = vi.fn(),
  ...overrides
}: Partial<AppSettings> & {
  desktopBrowserAvailable?: boolean;
  onSettingsChange?: (patch: Partial<AppSettings>) => void;
  onManagedBranchPrefixChange?: (prefix: string) => void;
} = {}) {
  const settings = {
    ...defaultAppSettings,
    telemetryEnabled: true,
    crashReportsEnabled: true,
    confirmThreadArchive: true,
    compactExpiredCache: true,
    managedBranchPrefix: "omnyo/",
    ...overrides,
  };

  const { wrapper } = createQueryClientTestHarness();

  return render(
    <>
      <GeneralSettingsSection
        settings={settings}
        disabled={false}
        onSettingsChange={onSettingsChange}
        desktopBrowserAvailable={desktopBrowserAvailable}
        onManagedBranchPrefixChange={onManagedBranchPrefixChange}
        navigateToThreadAfterCreate={false}
        onNavigateToThreadAfterCreateChange={vi.fn()}
        openLinksInAppBrowser={false}
        onOpenLinksInAppBrowserChange={vi.fn()}
        rewriteLocalhostLinks={false}
        onRewriteLocalhostLinksChange={vi.fn()}
      />
      <PrivacySettingsSection
        settings={settings}
        disabled={false}
        onSettingsChange={onSettingsChange}
      />
    </>,
    { wrapper },
  );
}

function branchPrefixInput() {
  const input = screen.getByLabelText("New branch prefix");

  if (!(input instanceof HTMLInputElement)) {
    throw new Error("New branch prefix control is not an input");
  }

  return input;
}

describe("new branch prefix setting", () => {
  it("saves a valid prefix on Enter", () => {
    const onChange = vi.fn();
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "sawyer/wt-" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("sawyer/wt-");
  });

  it("saves an empty prefix", () => {
    const onChange = vi.fn();
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("preserves the draft and reports an error when saving fails", async () => {
    const failedSave = Promise.reject(new Error("write failed"));
    void failedSave.catch(() => undefined);
    const onChange = vi.fn(() => failedSave);
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "team/" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Couldn't save"),
    );
    expect(input.value).toBe("team/");
  });

  it("refuses to save an invalid prefix while preserving the draft", () => {
    const onChange = vi.fn();
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "bad prefix/" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("bad prefix/");
  });

  it("reverts the draft on Escape", () => {
    const onChange = vi.fn();
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "sawyer/" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("omnyo/");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("localhost link rewrite setting", () => {
  it("offers device-aware routing on localhost too", () => {
    renderSection();
    expect(screen.getByText("Rewrite localhost links")).not.toBeNull();
    expect(screen.getByText("Links")).not.toBeNull();
  });

  it("keeps the Links section for the in-app browser setting", () => {
    renderSection({ desktopBrowserAvailable: true });
    expect(screen.getByText("Links")).not.toBeNull();
    expect(screen.getByText("Rewrite localhost links")).not.toBeNull();
  });
});

it("shows the saved telemetry preference and allows opting out", async () => {
  renderSection();

  const toggle = await screen.findByRole("switch", {
    name: "Weekly activity count",
  });

  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(sdk.system.experimental_usageConsent).toHaveBeenCalledWith({
      purpose: "count",
      choice: "declined",
      source: "settings",
    }),
  );
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
});

it("shows the saved crash reports preference and allows opting out", () => {
  const onChange = vi.fn();
  renderSection({ onSettingsChange: onChange });

  const toggle = screen.getByRole("switch", { name: "Crash reports" });

  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith({ crashReportsEnabled: false });
  cleanup();
  renderSection({ crashReportsEnabled: false });
  expect(
    screen
      .getByRole("switch", { name: "Crash reports" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

it("allows disabling archive confirmation and shows the saved preference", () => {
  const onChange = vi.fn();
  renderSection({ onSettingsChange: onChange });

  const toggle = screen.getByRole("switch", {
    name: "Thread archive confirmation",
  });

  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith({ confirmThreadArchive: false });
  cleanup();
  renderSection({ confirmThreadArchive: false });
  expect(
    screen
      .getByRole("switch", { name: "Thread archive confirmation" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

it("shows the saved compact-before-resume preference and allows turning it off", () => {
  const onChange = vi.fn();
  renderSection({ onSettingsChange: onChange });

  const toggle = screen.getByRole("switch", {
    name: "Offer to compact before resuming expired sessions",
  });

  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith({ compactExpiredCache: false });
  cleanup();
  renderSection({ compactExpiredCache: false });
  expect(
    screen
      .getByRole("switch", {
        name: "Offer to compact before resuming expired sessions",
      })
      .getAttribute("aria-checked"),
  ).toBe("false");
});
