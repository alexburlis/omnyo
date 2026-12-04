import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844, scale: 3 }),
  View: "View",
}));

vi.mock("@/lib/haptics", () => ({
  useHapticsEnabled: () => [false, () => {}],
}));

vi.mock("@/theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: {} }),
}));

vi.mock("@/screens/settings/SettingsRows", () => ({
  SettingsSwitchRow: "SettingsSwitchRow",
}));

vi.mock("@/screens/settings/settings-badges", () => ({
  useBadgeColors: () => ({ gray: "#888" }),
}));

vi.mock("./Icon", () => ({
  Icon: "Icon",
  isIconName: () => false,
}));

vi.mock("./ListRow", () => ({
  DisclosureChevron: "DisclosureChevron",
  LIST_ROW_ICON_SIZE: 20,
  SelectedCheck: "SelectedCheck",
}));

vi.mock("./Separator", () => ({
  Separator: "Separator",
}));

vi.mock("./Text", () => ({
  Text: "Text",
}));

import { HapticsSettingsRow } from "@/screens/settings/HapticsSettingsRow";
import { GROUPED_ROW_PADDING_X, rowTextInset } from "./Grouped";

describe("rowTextInset", () => {
  it("resolves 57px badge inset for wrapper rows declaring rowInset = 'badge'", () => {
    expect(HapticsSettingsRow.rowInset).toBe("badge");
    expect(rowTextInset(createElement(HapticsSettingsRow))).toBe(57);
  });

  it("supports direct props and defaults plain rows to horizontal padding", () => {
    function PlainRow() {
      return null;
    }

    expect(rowTextInset(createElement(PlainRow))).toBe(GROUPED_ROW_PADDING_X);
    expect(
      rowTextInset(createElement("div", { leading: createElement("span") } as never)),
    ).toBe(48);
  });
});
