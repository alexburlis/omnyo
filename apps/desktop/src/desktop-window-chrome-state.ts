export interface FocusableDesktopWindow {
  isFocused(): boolean;
  getChildWindows(): readonly Pick<FocusableDesktopWindow, "isFocused">[];
}

export function desktopWindowIsFocused(
  window: FocusableDesktopWindow | null,
  isMac: boolean,
): boolean {
  return (
    !isMac ||
    window === null ||
    window.isFocused() ||
    window.getChildWindows().some((child) => child.isFocused())
  );
}
