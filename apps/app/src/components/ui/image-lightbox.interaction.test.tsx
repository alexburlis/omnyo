// @vitest-environment jsdom

import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ImageLightbox } from "./image-lightbox";
import { useHorizontalDismissDrag } from "./use-horizontal-dismiss-drag";

function Preview({ onClose }: { onClose?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open image
      </button>
      <ImageLightbox
        imageSrc={open ? `/image-${index}.png` : null}
        imageAlt={`Image ${index}`}
        title="Image preview"
        hasMultipleImages
        onPrevious={() => setIndex(0)}
        onNext={() => setIndex(1)}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
      />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("dismisses from the backdrop or close control without hiding the app root", () => {
  const { container } = render(<Preview />);
  const trigger = screen.getByRole("button", { name: "Open image" });

  for (const target of ["backdrop", "close"]) {
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Image preview" });
    expect(dialog.parentElement).toBe(document.body);
    expect(container.closest('[inert], [aria-hidden="true"]')).toBeNull();
    fireEvent.click(
      target === "backdrop"
        ? dialog
        : screen.getByRole("button", { name: "Close image preview" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  }
});

it("keeps navigation open and restores the trigger after keyboard dismissal", () => {
  render(<Preview />);
  const trigger = screen.getByRole("button", { name: "Open image" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(screen.getByRole("img", { name: "Image 1" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(screen.getByRole("img", { name: "Image 0" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Reset image zoom" }),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("removes the visual immediately on dismissal", () => {
  render(<Preview />);
  fireEvent.click(screen.getByRole("button", { name: "Open image" }));
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByTestId("image-lightbox-exit")).toBeNull();
});

it("keeps image taps open and resets local zoom on navigation and reopening", () => {
  render(<Preview />);
  fireEvent.click(screen.getByRole("button", { name: "Open image" }));
  fireEvent.click(screen.getByRole("img", { name: "Image 0" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(
    screen.getByRole("button", { name: "Reset image zoom" }).textContent,
  ).toBe("150%");
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(
    screen.getByRole("button", { name: "Reset image zoom" }).textContent,
  ).toBe("100%");
  fireEvent.doubleClick(screen.getByRole("img", { name: "Image 1" }));
  expect(
    screen.getByRole("button", { name: "Reset image zoom" }).textContent,
  ).toBe("300%");
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Open image" }));
  expect(
    screen.getByRole("button", { name: "Reset image zoom" }).textContent,
  ).toBe("100%");
});

it("pinches locally, pans the enlarged image, and resets without dismissing", () => {
  class TestPointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "touch";
    }
  }

  vi.stubGlobal("PointerEvent", TestPointerEvent);

  try {
    render(<Preview />);
    fireEvent.click(screen.getByRole("button", { name: "Open image" }));
    const image = screen.getByRole("img", { name: "Image 0" });
    const area = screen.getByTestId("image-zoom-surface");
    Object.defineProperties(image, {
      clientWidth: { value: 300 },
      clientHeight: { value: 300 },
    });
    Object.defineProperties(area, {
      clientWidth: { value: 400 },
      clientHeight: { value: 600 },
    });
    fireEvent.pointerDown(area, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerDown(area, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 200,
    });
    fireEvent.pointerMove(area, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 400,
      clientY: 200,
    });
    expect(
      screen.getByRole("button", { name: "Reset image zoom" }).textContent,
    ).toBe("300%");
    fireEvent.pointerUp(area, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 400,
      clientY: 200,
    });
    const before = image.style.transform;
    fireEvent.pointerMove(area, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 140,
      clientY: 240,
    });
    expect(image.style.transform).not.toBe(before);
    fireEvent.pointerUp(area, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 140,
      clientY: 240,
    });
    fireEvent.click(area);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset image zoom" }));
    expect(image.style.transform).toBe("translate(0px, 0px) scale(1)");

    for (let tap = 0; tap < 2; tap++) {
      fireEvent.pointerDown(area, {
        pointerId: 3,
        pointerType: "touch",
        clientX: 150,
        clientY: 200,
      });
      fireEvent.pointerUp(area, {
        pointerId: 3,
        pointerType: "touch",
        clientX: 150,
        clientY: 200,
      });
    }

    fireEvent.doubleClick(image);
    expect(
      screen.getByRole("button", { name: "Reset image zoom" }).textContent,
    ).toBe("300%");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps image panning out of the containing panel's dismiss gesture", () => {
  const onDismiss = vi.fn();
  const onProgress = vi.fn();

  function Shelf() {
    const { beginPointerDrag } = useHorizontalDismissDrag({
      direction: "right",
      dismissTiming: "immediate",
      enabled: true,
      getWidth: () => 400,
      onClear: () => {},
      onDismiss,
      onProgress,
      resetKey: "open",
      suppressClick: false,
    });

    return (
      <div data-testid="swipe-parent" onPointerDown={beginPointerDrag}>
        <Preview />
      </div>
    );
  }

  class TestPointerEvent extends MouseEvent {
    pointerId = 1;
    pointerType = "touch";
  }

  vi.stubGlobal("PointerEvent", TestPointerEvent);

  function swipe(target: HTMLElement) {
    fireEvent.pointerDown(target, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 300,
      clientY: 200,
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 300,
      clientY: 200,
    });
  }

  render(<Shelf />);
  swipe(screen.getByTestId("swipe-parent"));
  expect(onDismiss).toHaveBeenCalledOnce();
  onDismiss.mockClear();
  onProgress.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Open image" }));
  swipe(screen.getByRole("img", { name: "Image 0" }));
  expect(onDismiss).not.toHaveBeenCalled();
  expect(onProgress).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeTruthy();
  vi.unstubAllGlobals();
});

it("renders placeholderSrc immediately behind the original until onLoad fires", () => {
  render(
    <ImageLightbox
      imageSrc="/full.png"
      placeholderSrc="/thumb-640.webp"
      imageAlt="Full image"
      title="Image preview"
      onClose={() => {}}
    />,
  );

  const dialog = screen.getByRole("dialog", { name: "Image preview" });
  const placeholder = dialog.querySelector('img[aria-hidden="true"]');
  expect(placeholder?.getAttribute("src")).toBe("/thumb-640.webp");

  const fullImage = screen.getByRole("img", { name: "Full image" });
  expect(fullImage.getAttribute("src")).toBe("/full.png");
  expect(fullImage.className).toContain("opacity-0");

  fireEvent.load(fullImage);
  expect(dialog.querySelector('img[aria-hidden="true"]')).toBeNull();
  expect(fullImage.className).not.toContain("opacity-0");
});

function DialogWithLightbox({ onClose }: { onClose?: () => void }) {
  const [dialogOpen, setDialogOpen] = useState(true);

  return (
    <>
      <output data-testid="parent-dialog-state">
        {dialogOpen ? "open" : "closed"}
      </output>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent overlayClassName="test-parent-dialog-overlay">
          <DialogTitle>Change this part</DialogTitle>
          <Preview onClose={onClose} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function renderInsideDialog(isCompactViewport: boolean, onClose?: () => void) {
  return render(
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <DialogWithLightbox onClose={onClose} />
    </CompactViewportOverrideProvider>,
  );
}

function getEffectivePointerEvents(element: HTMLElement): string {
  for (
    let current: HTMLElement | null = element;
    current !== null;
    current = current.parentElement
  ) {
    if (current.style.pointerEvents !== "") {
      return current.style.pointerEvents;
    }
  }

  return "auto";
}

function clickAsBrowser(element: HTMLElement) {
  const overlay = document.querySelector<HTMLElement>(
    ".test-parent-dialog-overlay",
  );

  const target =
    getEffectivePointerEvents(element) === "none" && overlay !== null
      ? overlay
      : element;

  fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  fireEvent.pointerUp(target);
  fireEvent.mouseUp(target);
  fireEvent.click(target);
}

async function openLightboxInsideDialog(
  isCompactViewport: boolean,
  onClose?: () => void,
) {
  renderInsideDialog(isCompactViewport, onClose);

  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
  const trigger = await screen.findByRole("button", { name: "Open image" });
  trigger.focus();
  clickAsBrowser(trigger);
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });

  return screen.getByRole("dialog", { name: "Image preview" });
}

it("closes only the lightbox when its controls are clicked inside a modal dialog", async () => {
  const onClose = vi.fn();
  const lightbox = await openLightboxInsideDialog(false, onClose);
  clickAsBrowser(screen.getByRole("img", { name: "Image 0" }));
  expect(screen.getByRole("dialog", { name: "Image preview" })).toBeTruthy();
  clickAsBrowser(screen.getByRole("button", { name: "Next image" }));
  expect(screen.getByRole("img", { name: "Image 1" })).toBeTruthy();
  clickAsBrowser(screen.getByRole("button", { name: "Close image preview" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "Image preview" })).toBeNull();
  expect(screen.getByTestId("parent-dialog-state").textContent).toBe("open");
  expect(getEffectivePointerEvents(lightbox)).not.toBe("none");

  clickAsBrowser(screen.getByRole("button", { name: "Open image" }));
  clickAsBrowser(screen.getByRole("dialog", { name: "Image preview" }));
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog", { name: "Image preview" })).toBeNull();
  expect(screen.getByTestId("parent-dialog-state").textContent).toBe("open");
});

it.each([
  ["a modal dialog", false],
  ["a compact drawer", true],
])(
  "keeps focus in the lightbox and closes only it on Escape inside %s",
  async (_label, isCompactViewport) => {
    const onClose = vi.fn();
    const lightbox = await openLightboxInsideDialog(isCompactViewport, onClose);
    expect(lightbox.contains(document.activeElement)).toBe(true);

    for (const shiftKey of [false, false, false, true, true, true]) {
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Tab",
        shiftKey,
      });
      expect(lightbox.contains(document.activeElement)).toBe(true);
    }

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Image preview" })).toBeNull();
    expect(screen.getByTestId("parent-dialog-state").textContent).toBe("open");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open image" }),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByTestId("parent-dialog-state").textContent).toBe(
      "closed",
    );
  },
);

it("loads fast 2048px src at 1x zoom and upgrades to fullResolutionSrc at >= 2x zoom with zero flash", () => {
  const fastSrc =
    "/api/v1/threads/thr_1/host-files/tmp/shot.png?thumbnailWidth=2048&thumbnailMode=fast";

  const rawSrc = "/api/v1/threads/thr_1/host-files/tmp/shot.png";

  render(
    <ImageLightbox
      imageSrc={fastSrc}
      fullResolutionSrc={rawSrc}
      placeholderSrc="/api/v1/threads/thr_1/host-files/tmp/shot.png?thumbnailWidth=640&thumbnailMode=fast"
      imageAlt="Screenshot"
      title="Screenshot"
      onClose={() => {}}
    />,
  );

  const img = screen.getByRole("img", { name: "Screenshot" });
  fireEvent.load(img);
  expect(img.getAttribute("src")).toBe(fastSrc);

  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(img.getAttribute("src")).toBe(fastSrc);

  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(img.getAttribute("src")).toBe(rawSrc);
  const dialog = screen.getByRole("dialog");
  const placeholder = dialog.querySelector('img[aria-hidden="true"]');
  expect(placeholder?.getAttribute("src")).toBe(fastSrc);
});

it("anchors wheel zoom to the focal pixel on both axes and keeps a failed upgrade visible", () => {
  render(
    <ImageLightbox
      imageSrc="/fast"
      fullResolutionSrc="/original"
      placeholderSrc="/small"
      imageAlt="Diagram"
      title="Diagram"
      onClose={() => {}}
    />,
  );
  const image = screen.getByRole("img", { name: "Diagram" });
  Object.defineProperties(image, {
    naturalWidth: { value: 800 },
    naturalHeight: { value: 400 },
    clientWidth: { value: 800 },
    clientHeight: { value: 400 },
  });
  fireEvent.load(image);
  const surface = screen.getByTestId("image-zoom-surface");
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  expect(
    fireEvent.wheel(image, {
      clientX: 550,
      clientY: 250,
      deltaY: -Math.log(2) / 0.0025,
      cancelable: true,
    }),
  ).toBe(false);
  expect(image.style.transform).toBe("translate(-150px, 50px) scale(2)");
  expect(image.getAttribute("src")).toBe("/original");
  fireEvent.error(image);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(surface.querySelector("img[aria-hidden]")?.getAttribute("src")).toBe(
    "/fast",
  );
});
