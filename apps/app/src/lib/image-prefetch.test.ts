import { afterEach, expect, it, vi } from "vitest";
import { prefetchImageUrl } from "./image-prefetch";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reserves speculative image reads for local connections and retries failed previews", () => {
  const started: { url: string; fail: () => void }[] = [];
  vi.stubGlobal(
    "Image",
    class {
      onerror = () => {};
      set src(url: string) {
        started.push({ url, fail: this.onerror });
      }
    },
  );

  const preview = "/api/v1/threads/a/host-files/photo.png?thumbnailWidth=2048";
  vi.stubGlobal("location", new URL("https://relay.example"));
  prefetchImageUrl(preview);
  vi.stubGlobal("location", new URL("http://127.0.0.1"));
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  prefetchImageUrl(preview);
  vi.stubGlobal("navigator", { connection: { saveData: false } });
  prefetchImageUrl("//example.org/photo.png");
  prefetchImageUrl("https://example.org/photo.png");
  expect(started).toHaveLength(0);

  prefetchImageUrl(preview);
  prefetchImageUrl(preview);
  expect(started).toHaveLength(1);
  started[0]?.fail();
  prefetchImageUrl(preview);
  expect(started.map(({ url }) => url)).toEqual([preview, preview]);
});
