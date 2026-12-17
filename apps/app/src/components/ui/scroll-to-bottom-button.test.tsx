// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_PAGE_HEADER_SURFACE_CLASS } from "@/components/layout/AppPageHeader";
import { AppToastContent } from "./app-toast";
import { ScrollToBottomButton } from "./scroll-to-bottom-button";

const appSourceRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(() => {
  cleanup();
});

describe("timeline and shell backdrop materials", () => {
  it("renders the scroll-to-bottom button on an opaque fill without blur", () => {
    const view = render(
      <ScrollToBottomButton visible active onClick={() => {}} />,
    );

    const button = view.getByRole("button", { name: "Jump to latest" });
    expect(button.textContent).toBe("Latest");
    expect(button.className).not.toContain("backdrop-blur");
    expect(button.className).toContain("bg-background");
    expect(button.className).not.toContain("hover:bg-state-hover");
    expect(button.className).toContain("hover:bg-accent");
    expect(button.className).not.toContain("invisible");
    expect(button.className).not.toContain("visibility");
    expect(button.querySelector(".animate-shine-icon")).not.toBeNull();
  });

  it("stops the shimmer and hides the button while it is not shown", () => {
    const view = render(
      <ScrollToBottomButton visible={false} active onClick={() => {}} />,
    );

    const button = view.getByRole("button", {
      name: "Jump to latest",
      hidden: true,
    });

    expect(button.className).toContain("invisible");
    expect(button.querySelector(".animate-shine-icon")).toBeNull();
  });

  it("keeps the jump button out of the popper :has selector during scroll", () => {
    const onClick = () => {};

    const view = render(
      <ScrollToBottomButton visible={false} onClick={onClick} />,
    );

    const button = view.getByRole("button", { hidden: true });

    expect(button.matches(".pointer-events-none")).toBe(false);
    expect(getComputedStyle(button).pointerEvents).toBe("none");

    view.rerender(<ScrollToBottomButton visible onClick={onClick} />);
    expect(getComputedStyle(button).pointerEvents).toBe("auto");
    expect(view.getByRole("button")).toBe(button);
  });

  it("keeps the shared page-header surface free of blur", () => {
    expect(APP_PAGE_HEADER_SURFACE_CLASS).not.toContain("backdrop-blur");
  });

  it("keeps the shared overlay backdrops free of blur", () => {
    const sharedUiRoot = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../packages/shared-ui",
    );

    for (const file of [
      "src/components/ui/dialog.tsx",
      "src/components/ui/drawer.tsx",
      "src/components/ui/responsive-overlay.tsx",
    ]) {
      const source = readFileSync(join(sharedUiRoot, file), "utf8");
      expect(source, file).not.toContain("backdrop-blur");
    }
  });

  it("limits shell filters to the raised material and compact drawer backdrop", () => {
    for (const file of [
      "app.css",
      "components/ui/theme.css",
      "components/layout/AppShellFrame.tsx",
      "components/layout/AppLayout.tsx",
      "components/ui/sidebar.tsx",
      "components/sidebar/AppNavRail.tsx",
      "components/promptbox/PromptBoxInternal.tsx",
      "components/promptbox/banner/ThreadGoalCard.tsx",
      "components/notifications/NotificationCenter.tsx",
      "components/AppToasterView.tsx",
      "components/ui/app-toast.tsx",
    ]) {
      const rawSource = readFileSync(join(appSourceRoot, file), "utf8");

      const source =
        file === "app.css"
          ? rawSource
              .replace(/\/\*[\s\S]*?\*\//g, "")
              .replace(
                /(\[data-sidebar-mobile-backdrop\]:is\([^)]+\)|\[data-follow-up-composer-anchor\]:has\([^{]+\)::before)\s*\{([^}]*)\}/g,
                (_rule, selector: string, declarations: string) => {
                  const value = selector.startsWith(
                    "[data-sidebar-mobile-backdrop]",
                  )
                    ? "blur(18px) saturate(160%)"
                    : "var(--material-raised-filter)";

                  return declarations.replace(
                    /(?:-webkit-)?backdrop-filter:\s*([^;]+);/g,
                    (_declaration, filter: string) => {
                      expect([value, "none"]).toContain(filter);

                      return "";
                    },
                  );
                },
              )
          : file === "components/ui/app-toast.tsx"
            ? rawSource.replace(
                "backdrop-filter-(--material-raised-filter)",
                "",
              )
            : rawSource;

      expect(source, file).not.toMatch(/backdrop-(?:blur|filter)/);
    }
  });

  it("renders toasts with the theme's raised surface and transparency controls", () => {
    const view = render(<AppToastContent title="Saved" tone="success" />);

    const surface = view.container.querySelector("[data-app-toast-surface]");

    expect(surface?.className).toContain("bg-(--material-raised)");
    expect(surface?.className).toContain(
      "backdrop-filter-(--material-raised-filter)",
    );
    expect(surface?.className).toContain("shadow-(--material-shadow-float)");
  });
});
