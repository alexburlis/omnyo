// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import {
  MOBILE_BRIDGE_VERSION,
  type NativeShellHandshake,
} from "@omnyo/client-core/mobile-bridge";
import { resetNativeShellForTests } from "@/lib/native-shell";
import {
  KEYBOARD_BASELINE_HEIGHT_PROPERTY,
  KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
  KEYBOARD_CLOSE_FALLBACK_MS,
  KEYBOARD_DURATION_PROPERTY,
  KEYBOARD_OPEN_MIN_SHRINK_PX,
  SHELL_SAFE_AREA_BOTTOM_PROPERTY,
  useMobileVisualViewportHeight,
  type VisualViewportShellLayout,
} from "./useMobileVisualViewportHeight";

class FakeVisualViewport extends EventTarget implements VisualViewport {
  height = 500;
  offsetLeft = 0;
  offsetTop = 20;
  onresize = null;
  onscroll = null;
  onscrollend = null;
  pageLeft = 0;
  pageTop = 0;
  scale = 1;
  width = 390;
}

function VisualViewportShell({
  enabled,
  shellKey = "initial",
  portaledShelf = false,
  settleIOSViewport = true,
  layout = "compact",
  withChatComposer = false,
}: {
  enabled: boolean;
  shellKey?: string;
  portaledShelf?: boolean;
  settleIOSViewport?: boolean;
  layout?: VisualViewportShellLayout;
  withChatComposer?: boolean;
}) {
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  useMobileVisualViewportHeight(shell, enabled, settleIOSViewport, layout);

  return (
    <div>
      <div key={shellKey} ref={setShell} data-testid="shell">
        {withChatComposer ? (
          <>
            <div data-chat-header="" />
            <div data-app-composer-role="primary">
              <div data-composer-prompt-visible="" data-follow-up-composer="">
                <textarea data-testid="composer-editor" />
              </div>
            </div>
          </>
        ) : null}
        <textarea data-testid="editor" />
        <textarea data-testid="other-editor" />
      </div>
      {portaledShelf ? (
        <CompactSecondaryPanelShelf
          open
          onClose={vi.fn()}
          srLabel="Thread details"
        >
          <div />
        </CompactSecondaryPanelShelf>
      ) : null}
    </div>
  );
}

function withFakeVisualViewport(
  visualViewport: FakeVisualViewport,
  run: () => Promise<void> | void,
) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    window,
    "visualViewport",
  );

  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: visualViewport,
  });

  const restore = () => {
    if (originalDescriptor) {
      Object.defineProperty(window, "visualViewport", originalDescriptor);
    } else {
      Reflect.deleteProperty(window, "visualViewport");
    }
  };

  try {
    const result = run();

    if (result instanceof Promise) {
      return result.finally(restore);
    }

    restore();
  } catch (error) {
    restore();
    throw error;
  }
}

function withElementClientHeight(
  element: HTMLElement,
  getHeight: () => number,
  run: () => Promise<void> | void,
) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    element,
    "clientHeight",
  );

  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: getHeight,
  });

  const restore = () => {
    if (originalDescriptor) {
      Object.defineProperty(element, "clientHeight", originalDescriptor);
    } else {
      Reflect.deleteProperty(element, "clientHeight");
    }
  };

  try {
    const result = run();

    if (result instanceof Promise) {
      return result.finally(restore);
    }

    restore();
  } catch (error) {
    restore();
    throw error;
  }
}

async function flushScheduledViewportPass() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });
  });
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetNativeShellForTests();
  Reflect.deleteProperty(window, "omnyo");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useMobileVisualViewportHeight", () => {
  it("shrinks the whole framed shell to the visible area while the keyboard is open", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    visualViewport.height = 1210;
    await withElementClientHeight(
      document.documentElement,
      () => 1210,
      async () => {
        await withFakeVisualViewport(visualViewport, async () => {
          const { unmount } = render(
            <VisualViewportShell enabled layout="framed" />,
          );

          const shell = screen.getByTestId("shell");
          const root = document.documentElement;

          act(() => {
            screen.getByTestId("editor").focus();
            visualViewport.height = 790;
            visualViewport.offsetTop = 280;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() =>
            expect(root.style.getPropertyValue("--omnyo-shell-height")).toBe(
              "790px",
            ),
          );
          expect(window.scrollTo).not.toHaveBeenCalled();
          expect(shell.style.top).toBe("");
          expect(shell.style.height).toBe("");
          expect(
            document.body.style.getPropertyValue("--omnyo-shell-height"),
          ).toBe("");
          expect(
            document.body.style.getPropertyValue(
              SHELL_SAFE_AREA_BOTTOM_PROPERTY,
            ),
          ).toBe("0px");
          expect(
            root.style.getPropertyValue(SHELL_SAFE_AREA_BOTTOM_PROPERTY),
          ).toBe("");

          act(() => {
            screen.getByTestId("editor").blur();
            visualViewport.height = 1210;
            visualViewport.offsetTop = 0;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() =>
            expect(root.style.getPropertyValue("--omnyo-shell-height")).toBe(
              "",
            ),
          );
          unmount();
        });
      },
    );
  });

  it("keeps the current shell above the keyboard after navigation replaces it", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    visualViewport.height = 874;
    await withElementClientHeight(
      document.body,
      () => 874,
      async () => {
        await withFakeVisualViewport(visualViewport, async () => {
          const { rerender, unmount } = render(<VisualViewportShell enabled />);
          const previousShell = screen.getByTestId("shell");
          rerender(<VisualViewportShell enabled shellKey="thread" />);
          const currentShell = screen.getByTestId("shell");

          act(() => {
            screen.getByTestId("editor").focus();
            visualViewport.height = 539;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(currentShell.style.height).toBe("539px"));
          expect(previousShell.isConnected).toBe(false);
          expect(previousShell.style.height).toBe("");

          act(() => {
            screen.getByTestId("editor").blur();
            visualViewport.height = 874;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(currentShell.style.height).toBe(""));
          unmount();
          expect(
            document.body.style.getPropertyValue("--omnyo-shell-height"),
          ).toBe("");
        });
      },
    );
  });

  it("publishes the corrected height where a body-portaled panel can inherit it", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 560,
      async () => {
        await withFakeVisualViewport(visualViewport, async () => {
          const { unmount } = render(
            <VisualViewportShell enabled portaledShelf />,
          );

          const shelf = await screen.findByTestId("secondary-panel-shelf");

          expect(shelf.parentElement).toBe(document.body);
          expect(shelf.className).toContain("h-(--omnyo-shell-height)");
          await waitFor(() =>
            expect(
              document.body.style.getPropertyValue("--omnyo-shell-height"),
            ).toBe("500px"),
          );

          unmount();
          expect(
            document.body.style.getPropertyValue("--omnyo-shell-height"),
          ).toBe("");
        });
      },
    );
  });

  it("keeps the app shell bottom aligned with visual viewport changes", async () => {
    const visualViewport = new FakeVisualViewport();
    await withFakeVisualViewport(visualViewport, async () => {
      const { rerender } = render(<VisualViewportShell enabled />);
      const shell = screen.getByTestId("shell");
      const viewportStyleRoot = document.body;
      expect(shell.style.top).toBe("20px");
      expect(shell.style.height).toBe("500px");
      expect(
        viewportStyleRoot.style.getPropertyValue("--omnyo-shell-height"),
      ).toBe("500px");

      act(() => {
        visualViewport.height = 300;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("300px"));
      expect(
        viewportStyleRoot.style.getPropertyValue("--omnyo-shell-height"),
      ).toBe("300px");

      rerender(<VisualViewportShell enabled={false} />);
      expect(shell.style.top).toBe("");
      expect(shell.style.height).toBe("");
      expect(
        viewportStyleRoot.style.getPropertyValue("--omnyo-shell-height"),
      ).toBe("");
    });
  });

  it("corrects an embedded browser only when its layout fails to resize", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    let shellContainingBlockHeight = 500;
    await withElementClientHeight(
      document.documentElement,
      () => visualViewport.height,
      async () =>
        withElementClientHeight(
          document.body,
          () => shellContainingBlockHeight,
          async () =>
            withFakeVisualViewport(visualViewport, async () => {
              render(<VisualViewportShell enabled settleIOSViewport={false} />);
              const shell = screen.getByTestId("shell");
              const viewportStyleRoot = document.body;
              const editor = screen.getByTestId("editor");
              expect(shell.style.top).toBe("");
              expect(shell.style.height).toBe("");
              expect(
                viewportStyleRoot.style.getPropertyValue(
                  "--omnyo-shell-height",
                ),
              ).toBe("");

              act(() => {
                shellContainingBlockHeight = 560;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe("500px"));
              expect(shell.style.top).toBe("0px");
              expect(
                viewportStyleRoot.style.getPropertyValue(
                  "--omnyo-shell-height",
                ),
              ).toBe("500px");

              act(() => {
                shellContainingBlockHeight = 500;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe(""));
              expect(
                viewportStyleRoot.style.getPropertyValue(
                  "--omnyo-shell-height",
                ),
              ).toBe("");

              act(() => {
                visualViewport.height = 300;
                visualViewport.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe("300px"));
              expect(shell.style.top).toBe("0px");
              expect(
                viewportStyleRoot.style.getPropertyValue(
                  "--omnyo-shell-height",
                ),
              ).toBe("300px");

              act(() => editor.focus());
              act(() => editor.blur());
              expect(shell.style.height).toBe("300px");

              act(() => {
                shellContainingBlockHeight = 300;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe(""));
              expect(shell.style.top).toBe("");
              expect(
                viewportStyleRoot.style.getPropertyValue(
                  "--omnyo-shell-height",
                ),
              ).toBe("");
            }),
        ),
    );
  });

  it("compensates when Safari leaves the visual viewport panned", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      expect(window.scrollTo).not.toHaveBeenCalled();

      act(() => {
        visualViewport.offsetTop = 340;
        visualViewport.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() =>
        expect(screen.getByTestId("shell").style.top).toBe("340px"),
      );
      expect(window.scrollTo).not.toHaveBeenCalled();
      expect(screen.getByTestId("shell").style.height).toBe("500px");
    });
  });

  it.each(["compact", "framed"] as const)(
    "recovers the %s shell after late iOS keyboard geometry without a resize event",
    async (layout) => {
      const visualViewport = new FakeVisualViewport();
      visualViewport.offsetTop = 0;

      const root =
        layout === "framed" ? document.documentElement : document.body;

      await withElementClientHeight(
        root,
        () => 500,
        () =>
          withFakeVisualViewport(visualViewport, async () => {
            render(<VisualViewportShell enabled layout={layout} />);
            const shell = screen.getByTestId("shell");
            const editor = screen.getByTestId("editor");
            act(() => editor.focus());

            act(() => {
              visualViewport.height = 300;
              visualViewport.offsetTop = 80;
              visualViewport.dispatchEvent(new Event("resize"));
            });
            await waitFor(() =>
              expect(root.style.getPropertyValue("--omnyo-shell-height")).toBe(
                "300px",
              ),
            );

            act(() => editor.blur());
            expect(root.style.getPropertyValue("--omnyo-shell-height")).toBe(
              "300px",
            );

            visualViewport.height = 500;
            await waitFor(() =>
              expect(root.style.getPropertyValue("--omnyo-shell-height")).toBe(
                "",
              ),
            );
            expect(shell.style.height).toBe("");
            expect(shell.style.top).toBe("");
            expect(
              document.body.style.getPropertyValue(
                SHELL_SAFE_AREA_BOTTOM_PROPERTY,
              ),
            ).toBe("");
          }),
      );
    },
  );

  it("keeps the shortened shell when focus moves between keyboard targets", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const shell = screen.getByTestId("shell");
      const editor = screen.getByTestId("editor");
      const otherEditor = screen.getByTestId("other-editor");

      act(() => {
        visualViewport.height = 300;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("300px"));

      act(() => editor.focus());
      act(() => otherEditor.focus());

      expect(shell.style.height).toBe("300px");
      expect(shell.style.transition).toBe("");
    });
  });

  it("collapses the bottom safe-area inset while the keyboard is open", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const viewportStyleRoot = document.body;
      const editor = screen.getByTestId("editor");
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");

      act(() => {
        editor.focus();
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");

      act(() => {
        visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("0px");
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "other",
      );
      act(() => {
        editor.blur();
      });
      await flushScheduledViewportPass();
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "other",
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("0px");

      act(() => {
        visualViewport.height = 500;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
        false,
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
    });
  });

  it("clears keyboard state via the fallback timer if the viewport never restores after blur", async () => {
    vi.useFakeTimers();
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, () => {
      render(<VisualViewportShell enabled settleIOSViewport={false} />);
      const viewportStyleRoot = document.body;
      const editor = screen.getByTestId("editor");

      act(() => {
        editor.focus();
        visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      vi.advanceTimersByTime(20);
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "other",
      );

      act(() => {
        editor.blur();
      });
      vi.advanceTimersByTime(KEYBOARD_CLOSE_FALLBACK_MS - 1);
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "other",
      );

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
        false,
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
    });
  });

  it("classifies primary chat composer focus separately from other inputs", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled withChatComposer />);
      const viewportStyleRoot = document.body;

      act(() => {
        screen.getByTestId("composer-editor").focus();
        visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );

      act(() => {
        screen.getByTestId("editor").focus();
      });
      await flushScheduledViewportPass();
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "other",
      );
    });
  });

  it("tracks native bridge keyboard events, ignores small bars, and stays open on refocus during closing", async () => {
    const handshake: NativeShellHandshake = {
      bridgeVersion: MOBILE_BRIDGE_VERSION,
      appVersion: "1.0.0",
      platform: "ios",
      profileMode: "direct",
      secureContext: true,
      safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
      capabilities: ["keyboard"],
    };

    const listeners = new Set<(event: unknown) => void>();
    (window as unknown as Record<string, unknown>).omnyo = {
      native: {
        ...handshake,
        post: vi.fn(),
        request: vi.fn(async () => ({})),
        subscribe: (listener: (event: unknown) => void) => {
          listeners.add(listener);

          return () => listeners.delete(listener);
        },
      },
    };
    resetNativeShellForTests();

    const emitKeyboard = (
      phase: "will-show" | "did-show" | "will-hide" | "did-hide",
      height: number,
      durationMs: number,
    ) => {
      const event = { type: "keyboard", phase, height, durationMs };

      for (const listener of listeners) listener(event);
    };

    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      const view = render(<VisualViewportShell enabled withChatComposer />);
      const viewportStyleRoot = document.body;

      act(() => {
        screen.getByTestId("composer-editor").focus();
        emitKeyboard("will-show", 40, 250);
      });
      expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
        false,
      );

      act(() => {
        emitKeyboard("will-show", 300, 250);
      });
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(KEYBOARD_DURATION_PROPERTY),
      ).toBe("250ms");
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("0px");

      act(() => {
        emitKeyboard("did-show", 300, 0);
        emitKeyboard("will-hide", 0, 220);
      });
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(KEYBOARD_DURATION_PROPERTY),
      ).toBe("220ms");

      act(() => {
        screen.getByTestId("composer-editor").focus();
      });
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );

      act(() => {
        emitKeyboard("did-hide", 0, 0);
      });
      expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
        false,
      );
      expect(
        viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
      ).toBe(false);
      expect(
        viewportStyleRoot.style.getPropertyValue(
          KEYBOARD_BASELINE_HEIGHT_PROPERTY,
        ),
      ).toBe("");
      expect(
        viewportStyleRoot.style.getPropertyValue(KEYBOARD_DURATION_PROPERTY),
      ).toBe("220ms");
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
      view.unmount();
    });

    expect(
      document.body.style.getPropertyValue(KEYBOARD_DURATION_PROPERTY),
    ).toBe("");
  });

  it("freezes baseline geometry across armed/open/closing and clears it on close and unmount", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    document.body.style.setProperty("--omnyo-effective-safe-bottom", "18px");

    try {
      await withFakeVisualViewport(visualViewport, async () => {
        const view = render(<VisualViewportShell enabled withChatComposer />);
        const viewportStyleRoot = document.body;
        const editor = screen.getByTestId("composer-editor");

        act(() => {
          editor.focus();
        });
        await flushScheduledViewportPass();
        expect(
          viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
        ).toBe(true);
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_HEIGHT_PROPERTY,
          ),
        ).toBe("500px");
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
          ),
        ).toBe("18px");

        act(() => {
          visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await flushScheduledViewportPass();
        expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
          "composer",
        );
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_HEIGHT_PROPERTY,
          ),
        ).toBe("500px");
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
          ),
        ).toBe("18px");

        act(() => {
          visualViewport.height = 470;
          visualViewport.dispatchEvent(new Event("resize"));
          editor.blur();
        });
        await flushScheduledViewportPass();
        expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
          false,
        );
        expect(
          viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
        ).toBe(true);
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_HEIGHT_PROPERTY,
          ),
        ).toBe("500px");

        act(() => {
          visualViewport.height = 500;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await flushScheduledViewportPass();
        expect(
          viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
        ).toBe(false);
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_HEIGHT_PROPERTY,
          ),
        ).toBe("");
        expect(
          viewportStyleRoot.style.getPropertyValue(
            KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
          ),
        ).toBe("");

        act(() => {
          editor.focus();
        });
        await flushScheduledViewportPass();
        expect(
          viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
        ).toBe(true);
        view.unmount();
        expect(
          viewportStyleRoot.hasAttribute("data-software-keyboard-baseline"),
        ).toBe(false);
      });
    } finally {
      document.body.style.removeProperty("--omnyo-effective-safe-bottom");
    }
  });

  it("applies native will-hide duration and extends fallback timer even after focusout", async () => {
    vi.useFakeTimers();

    const handshake: NativeShellHandshake = {
      bridgeVersion: MOBILE_BRIDGE_VERSION,
      appVersion: "1.0.0",
      platform: "ios",
      profileMode: "direct",
      secureContext: true,
      safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
      capabilities: ["keyboard"],
    };

    const listeners = new Set<(event: unknown) => void>();
    (window as unknown as Record<string, unknown>).omnyo = {
      native: {
        ...handshake,
        post: vi.fn(),
        request: vi.fn(async () => ({})),
        subscribe: (listener: (event: unknown) => void) => {
          listeners.add(listener);

          return () => listeners.delete(listener);
        },
      },
    };
    resetNativeShellForTests();

    const emitKeyboard = (
      phase: "will-show" | "did-show" | "will-hide" | "did-hide",
      height: number,
      durationMs: number,
    ) => {
      const event = { type: "keyboard", phase, height, durationMs };

      for (const listener of listeners) listener(event);
    };

    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, () => {
      render(<VisualViewportShell enabled withChatComposer />);
      const viewportStyleRoot = document.body;
      const editor = screen.getByTestId("composer-editor");

      act(() => {
        editor.focus();
        emitKeyboard("will-show", 300, 250);
        visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
        visualViewport.dispatchEvent(new Event("resize"));
        emitKeyboard("did-show", 300, 0);
        editor.blur();
        emitKeyboard("will-hide", 0, 380);
      });

      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );
      expect(
        viewportStyleRoot.style.getPropertyValue(KEYBOARD_DURATION_PROPERTY),
      ).toBe("380ms");

      act(() => {
        vi.advanceTimersByTime(579);
      });
      expect(viewportStyleRoot.getAttribute("data-software-keyboard")).toBe(
        "composer",
      );

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
        false,
      );
    });
  });

  it("resets stale baseline height on orientation width change without getting stuck open", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    visualViewport.width = 393;
    visualViewport.height = 852;
    let containingBlockHeight = 852;

    await withElementClientHeight(
      document.body,
      () => containingBlockHeight,
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell enabled withChatComposer />);
          const viewportStyleRoot = document.body;
          const editor = screen.getByTestId("composer-editor");

          act(() => {
            editor.focus();
          });
          await flushScheduledViewportPass();
          expect(
            viewportStyleRoot.style.getPropertyValue(
              KEYBOARD_BASELINE_HEIGHT_PROPERTY,
            ),
          ).toBe("852px");

          act(() => {
            containingBlockHeight = 393;
            visualViewport.width = 852;
            visualViewport.height = 393;
            window.dispatchEvent(new Event("orientationchange"));
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await flushScheduledViewportPass();
          expect(viewportStyleRoot.hasAttribute("data-software-keyboard")).toBe(
            false,
          );
          expect(
            viewportStyleRoot.style.getPropertyValue(
              KEYBOARD_BASELINE_HEIGHT_PROPERTY,
            ),
          ).toBe("393px");
        }),
    );
  });

  it("does not rewrite shell height or --omnyo-shell-height when only offsetTop changes", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const shell = screen.getByTestId("shell");
      const viewportStyleRoot = document.body;
      expect(shell.style.height).toBe("500px");

      const setShellHeightProperty = vi.spyOn(
        viewportStyleRoot.style,
        "setProperty",
      );

      act(() => {
        visualViewport.offsetTop = 48;
        visualViewport.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() => expect(shell.style.top).toBe("48px"));
      expect(setShellHeightProperty).not.toHaveBeenCalled();
    });
  });

  it("avoids spurious Android height override when ResizeObserver updates the layout viewport", async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let observerCallback: ResizeObserverCallback | null = null;

    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallback = callback;
      }

      observe() {}
      disconnect() {}
      unobserve() {}
    }

    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    let containingBlockHeight = 800;
    visualViewport.height = 800;

    try {
      await withElementClientHeight(
        document.body,
        () => containingBlockHeight,
        async () =>
          withFakeVisualViewport(visualViewport, async () => {
            render(<VisualViewportShell enabled settleIOSViewport={false} />);
            const shell = screen.getByTestId("shell");
            expect(shell.style.height).toBe("");

            act(() => {
              containingBlockHeight = 500;
              visualViewport.height = 500;
              observerCallback?.([], {} as ResizeObserver);
              visualViewport.dispatchEvent(new Event("resize"));
            });
            await flushScheduledViewportPass();
            expect(shell.style.height).toBe("");
            expect(
              document.body.style.getPropertyValue("--omnyo-shell-height"),
            ).toBe("");
          }),
      );
    } finally {
      if (originalResizeObserver === undefined) {
        vi.unstubAllGlobals();
      } else {
        vi.stubGlobal("ResizeObserver", originalResizeObserver);
      }
    }
  });

  it("does not collapse the inset for a URL bar that only shrinks a little", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const viewportStyleRoot = document.body;
      act(() => {
        screen.getByTestId("editor").focus();
      });
      await flushScheduledViewportPass();
      act(() => {
        visualViewport.height = 500 - (KEYBOARD_OPEN_MIN_SHRINK_PX - 1);
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
    });
  });

  it("leaves pinch-zoom pans alone", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const shell = screen.getByTestId("shell");

      act(() => {
        visualViewport.scale = 2;
        visualViewport.offsetTop = 340;
        visualViewport.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() => expect(shell.style.height).toBe(""));
      expect(shell.style.top).toBe("");
      expect(window.scrollTo).not.toHaveBeenCalled();
    });
  });

  it("writes shell geometry only when a pass computes new values", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell enabled />);
      const shell = screen.getByTestId("shell");
      const viewportStyleRoot = document.body;
      expect(shell.style.height).toBe("500px");

      const setShellHeightProperty = vi.spyOn(
        viewportStyleRoot.style,
        "setProperty",
      );

      act(() => {
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(setShellHeightProperty).not.toHaveBeenCalled();

      act(() => {
        visualViewport.height = 480;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("480px"));
      expect(setShellHeightProperty).toHaveBeenCalledTimes(1);
    });
  });

  it("reads the containing block only when the layout viewport can change", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    let containingBlockReads = 0;
    await withElementClientHeight(
      document.body,
      () => {
        containingBlockReads += 1;

        return 800;
      },
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell enabled settleIOSViewport={false} />);
          const shell = screen.getByTestId("shell");
          expect(shell.style.height).toBe("500px");
          const readsAfterMount = containingBlockReads;

          act(() => {
            visualViewport.offsetTop = 40;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await waitFor(() => expect(shell.style.top).toBe("40px"));
          act(() => {
            visualViewport.height = 460;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(shell.style.height).toBe("460px"));
          expect(containingBlockReads).toBe(readsAfterMount);

          act(() => {
            window.dispatchEvent(new Event("resize"));
          });
          await waitFor(() =>
            expect(containingBlockReads).toBe(readsAfterMount + 1),
          );
        }),
    );
  });

  it("runs a geometry pass when an editor is focused programmatically", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 500,
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell enabled />);
          const shell = screen.getByTestId("shell");
          const editor = screen.getByTestId("editor");
          expect(shell.style.height).toBe("");

          visualViewport.height = 300;
          act(() => editor.focus());
          await waitFor(() => expect(shell.style.height).toBe("300px"));
        }),
    );
  });

  it("ignores visual viewport pans without a keyboard or an applied override", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 500,
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell enabled />);
          const shell = screen.getByTestId("shell");
          const editor = screen.getByTestId("editor");
          expect(shell.style.height).toBe("");

          act(() => {
            visualViewport.offsetTop = 340;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await flushScheduledViewportPass();
          expect(window.scrollTo).not.toHaveBeenCalled();
          expect(shell.style.top).toBe("");

          visualViewport.offsetTop = 0;
          act(() => editor.focus());
          await flushScheduledViewportPass();
          expect(shell.style.top).toBe("");
          act(() => {
            visualViewport.offsetTop = 340;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await waitFor(() => expect(shell.style.top).toBe("340px"));
          expect(window.scrollTo).not.toHaveBeenCalled();
        }),
    );
  });
});
