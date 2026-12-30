import { assertBrowserStorageMigrationV1 } from "./lib/legacy-browser-storage-v1";
import { importLegacyBrowserPreferences } from "./lib/legacy-browser-preferences";
import { installSlowOperationDiagnostics } from "./lib/slow-operation-diagnostics";
import { installViewportZoomGuard } from "./lib/viewport-zoom-guard";

function showStartupError(headingText: string, detailText: string): void {
  const root = document.getElementById("root");

  if (!root) return;
  const screen = document.createElement("main");
  screen.setAttribute("role", "alert");
  const heading = document.createElement("h1");
  heading.textContent = headingText;
  const detail = document.createElement("p");
  detail.textContent = detailText;
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = "Reload";
  reload.addEventListener("click", () => window.location.reload());
  screen.append(heading, detail, reload);
  root.replaceChildren(screen);
}

async function startApp(): Promise<void> {
  try {
    assertBrowserStorageMigrationV1();
  } catch {
    showStartupError(
      "Saved browser data needs review",
      "The migration stopped and preserved your saved copies. Reload to try again.",
    );

    return;
  }

  importLegacyBrowserPreferences();

  try {
    const boot = Reflect.get(window, "__omnyoBootV1") as
      | { checkLocal?: Promise<boolean>; promise: Promise<{ text: string }> }
      | undefined;

    if (boot?.checkLocal && (await boot.checkLocal)) {
      const [{ isLocalAuthResponse, requireLocalAuth }, result] =
        await Promise.all([
          import("./lib/local-auth-prompt"),
          boot.promise.catch(() => null),
        ]);

      if (result && isLocalAuthResponse(result.text)) {
        requireLocalAuth("boot");
        const { showBrowserUnlock } = await import("./browser-unlock");
        showBrowserUnlock();

        return;
      }
    }

    await import("./app-entry");
  } catch {
    showStartupError("Could not start the app", "Reload to try again.");
  }
}

installSlowOperationDiagnostics();

installViewportZoomGuard();

void startApp();
