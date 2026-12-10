// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { probeHtmlPreviewUrl } from "./html-preview-probe";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(
  respond: (init: RequestInit | undefined) => Response | Promise<Response>,
) {
  const fetchMock = vi.fn(async (_input: URL, init?: RequestInit) =>
    respond(init),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

describe("probeHtmlPreviewUrl", () => {
  it("passes a URL that serves the file with one HEAD request", async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 200 }));

    await expect(
      probeHtmlPreviewUrl("/files/a.html", new AbortController().signal),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads the server's JSON error message after a failed HEAD", async () => {
    stubFetch((init) =>
      init?.method === "HEAD"
        ? new Response(null, { status: 502 })
        : Response.json(
            { code: "host_offline", message: "Host Alex’s Mac is offline" },
            { status: 502 },
          ),
    );

    await expect(
      probeHtmlPreviewUrl("/files/a.html", new AbortController().signal),
    ).resolves.toBe("HTTP 502: Host Alex’s Mac is offline");
  });

  it("names a network failure", async () => {
    stubFetch(() => Promise.reject(new TypeError("Failed to fetch")));

    await expect(
      probeHtmlPreviewUrl("/files/a.html", new AbortController().signal),
    ).resolves.toBe("Couldn’t reach the Omnyo server: Failed to fetch");
  });

  it("does not probe a cross-origin URL it cannot read", async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 500 }));

    await expect(
      probeHtmlPreviewUrl(
        "https://preview.example.com/a.html",
        new AbortController().signal,
      ),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
