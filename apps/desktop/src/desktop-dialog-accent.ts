import type { OmnyoDesktopWindowState } from "@omnyo/desktop-contract";

export function desktopDialogAccentCss(
  accent: OmnyoDesktopWindowState["systemAccent"] = null,
): string {
  return `:root { --dialog-accent: ${accent?.accent ?? "#23262d"}; --dialog-accent-text: ${accent ? "#ffffff" : "#fdfeff"}; }
    @media (prefers-color-scheme: dark) { :root { --dialog-accent: ${accent?.accent ?? "#606369"}; --dialog-accent-text: #ffffff; } }`;
}
