// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PdfPage } from "./PdfPage";
import type { PdfRequest, PdfResponse } from "./pdf-protocol";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("discards stale zoom results and releases transferred pixels immediately", () => {
  const worker = Object.assign(new EventTarget(), {
    postMessage: vi.fn<(request: PdfRequest) => void>(),
  });

  const putImageData = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("ImageData", class {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData,
  } as unknown as CanvasRenderingContext2D);
  const info = { page: 1, rotation: 0, width: 100, height: 100, glyphs: [] };

  const page = (zoom: number) => (
    <PdfPage
      worker={worker as unknown as Worker}
      info={info}
      zoom={zoom}
      matches={[]}
      selection={null}
      onSelect={vi.fn()}
    />
  );

  const view = render(page(1));
  view.rerender(page(2));
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  const canvas = view.container.querySelector("canvas")!;

  function deliver(index: number) {
    const request = worker.postMessage.mock.calls[index]![0];

    if (request.type !== "render") throw new Error("Missing render request");
    const pixels = new ArrayBuffer(request.tile.w * request.tile.h * 4);
    worker.dispatchEvent(
      new MessageEvent("message", {
        data: { ...request, pixels } satisfies PdfResponse,
      }),
    );

    return pixels;
  }

  expect(deliver(0).byteLength).toBe(0);
  expect(putImageData).not.toHaveBeenCalled();
  expect(deliver(1).byteLength).toBe(0);
  expect(putImageData).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(200);
  view.unmount();
  expect([canvas.width, canvas.height]).toEqual([0, 0]);
  expect(disconnect).toHaveBeenCalledTimes(2);
  deliver(1);
  expect(putImageData).toHaveBeenCalledOnce();
});
