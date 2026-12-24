import { compactDesktopMenuLabel } from "@omnyo/desktop-contract";

export function desktopMenuLabel(text: string, shortLabel?: string) {
  const label = compactDesktopMenuLabel(text, shortLabel);

  return label === text
    ? { label }
    : { label, accessibilityLabel: text, toolTip: text };
}
