interface SettingsTargetWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface SettingsOpenerDependencies<
  Window extends SettingsTargetWindow,
> {
  getApplicationWindow(): Window | null;
  getCurrentWindowUrl(): string | null;
  isAppLoaded(): boolean;
  sendOpenSettings(window: Window): void;
  createWindow(initialUrl: string): Promise<unknown>;
  logWarning(message: string): void;
}

/**
 * Opens Settings inside an application window: the target window is restored
 * and focused first, and macOS (which keeps running with no windows) gets a
 * new window at `/settings`. While the startup or error view is showing there
 * is no app to route, so the new window shows that view instead.
 */
export function createSettingsOpener<Window extends SettingsTargetWindow>(
  deps: SettingsOpenerDependencies<Window>,
): () => void {
  let opening: Promise<void> | null = null;

  return () => {
    const target = deps.getApplicationWindow();

    if (target !== null) {
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      deps.sendOpenSettings(target);

      return;
    }

    const currentUrl = deps.getCurrentWindowUrl();

    if (currentUrl === null || opening !== null) return;

    opening = deps
      .createWindow(settingsWindowUrl(currentUrl, deps.isAppLoaded()))
      .then(
        () => undefined,
        (error: unknown) => deps.logWarning(String(error)),
      )
      .finally(() => {
        opening = null;
      });
  };
}

function settingsWindowUrl(currentUrl: string, appLoaded: boolean): string {
  if (!appLoaded || !/^https?:\/\//i.test(currentUrl)) return currentUrl;

  return new URL("/settings", currentUrl).href;
}
