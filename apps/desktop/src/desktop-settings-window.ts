import type {
  DesktopBrowserWindow,
  DesktopWindowFactory,
} from "./desktop-window-factory.js";

export function createSettingsWindowController(
  factory: Pick<DesktopWindowFactory, "createWindow">,
  register: (window: DesktopBrowserWindow) => void,
) {
  let window: DesktopBrowserWindow | null = null;
  let opening: Promise<DesktopBrowserWindow> | null = null;

  return {
    isSettingsWindow(id: number): boolean {
      return window?.id === id;
    },
    async open(serverUrl: string): Promise<DesktopBrowserWindow> {
      if (window !== null && !window.isDestroyed()) {
        window.show();
        window.focus();

        return window;
      }

      if (opening !== null) return opening;
      const url = new URL("/settings", serverUrl);
      url.searchParams.set("window", "settings");
      opening = factory
        .createWindow({
          initialUrl: url.href,
          stateKey: null,
          role: "settings",
        })
        .then((created) => {
          window = created;
          register(created);
          created.on("closed", () => {
            if (window === created) window = null;
          });

          return created;
        });

      try {
        return await opening;
      } finally {
        opening = null;
      }
    },
  };
}
