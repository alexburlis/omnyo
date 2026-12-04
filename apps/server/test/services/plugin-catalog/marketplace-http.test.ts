import type { LookupAddress, LookupOptions } from "node:dns";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  assertPublicMarketplaceAddress,
  assertPublicMarketplaceUrl,
  boundedResponseJson,
  createPublicMarketplaceFetch,
  createPublicMarketplaceLookup,
} from "../../../src/services/plugin-catalog/marketplace-http.js";

describe("marketplace HTTP policy", () => {
  it.each([
    "https://localhost/marketplace.json",
    "https://catalog.localhost/marketplace.json",
    "https://127.0.0.1/marketplace.json",
    "https://198.18.0.1/marketplace.json",
    "https://[::1]/marketplace.json",
    "https://example.com:8443/marketplace.json",
    "https://user:secret@example.com/marketplace.json",
  ])("refuses a non-public target before the request: %s", (url) => {
    expect(() => assertPublicMarketplaceUrl(url)).toThrow();
  });

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
  ])("refuses a private or special network address: %s", (address) => {
    expect(() => assertPublicMarketplaceAddress(address)).toThrow(
      /non-public/u,
    );
  });

  it("accepts a public target on the standard HTTPS port", () => {
    expect(
      assertPublicMarketplaceUrl(
        "https://marketplace.example.com/marketplace.json",
      ).toString(),
    ).toBe("https://marketplace.example.com/marketplace.json");
    expect(() => assertPublicMarketplaceAddress("93.184.216.34")).not.toThrow();
    expect(() =>
      assertPublicMarketplaceAddress("2606:2800:220:1:248:1893:25c8:1946"),
    ).not.toThrow();
  });

  it("rejects a DNS answer when any candidate address is private", async () => {
    const lookup = createPublicMarketplaceLookup((_hostname, callback) => {
      callback(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]);
    });

    const result = new Promise<LookupAddress[]>((resolve, reject) => {
      lookup(
        "marketplace.example.com",
        { all: true } as LookupOptions,
        (error, addresses) => {
          if (error !== null) {
            reject(error);

            return;
          }

          resolve(addresses as LookupAddress[]);
        },
      );
    });

    await expect(result).rejects.toThrow(/non-public address 127\.0\.0\.1/u);
  });

  it("allows DNS answers in 198.18.0.0/15 for hostnames behind Fake-IP VPNs", async () => {
    const lookup = createPublicMarketplaceLookup((_hostname, callback) => {
      callback(null, [
        { address: "198.18.0.1", family: 4 },
        { address: "198.19.255.254", family: 4 },
      ]);
    });

    const allResult = await new Promise<LookupAddress[]>((resolve, reject) => {
      lookup(
        "getomnyo.app",
        { all: true } as LookupOptions,
        (error, addresses) => {
          if (error !== null) {
            reject(error);

            return;
          }

          resolve(addresses as LookupAddress[]);
        },
      );
    });

    expect(allResult).toEqual([
      { address: "198.18.0.1", family: 4 },
      { address: "198.19.255.254", family: 4 },
    ]);

    const singleResult = await new Promise<{
      address: string;
      family: number | undefined;
    }>((resolve, reject) => {
      lookup(
        "getomnyo.app",
        {} as LookupOptions,
        (error, address, family) => {
          if (error !== null) {
            reject(error);

            return;
          }

          resolve({ address: address as string, family });
        },
      );
    });

    expect(singleResult).toEqual({ address: "198.18.0.1", family: 4 });
  });

  it("still rejects a Fake-IP DNS answer mixed with a private address", async () => {
    const lookup = createPublicMarketplaceLookup((_hostname, callback) => {
      callback(null, [
        { address: "198.18.0.1", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]);
    });

    const result = new Promise<LookupAddress[]>((resolve, reject) => {
      lookup(
        "getomnyo.app",
        { all: true } as LookupOptions,
        (error, addresses) => {
          if (error !== null) {
            reject(error);

            return;
          }

          resolve(addresses as LookupAddress[]);
        },
      );
    });

    await expect(result).rejects.toThrow(/non-public address 127\.0\.0\.1/u);
  });

  it("still rejects 198.18.0.0/15 in lookup when hostname is a literal IP", async () => {
    const lookup = createPublicMarketplaceLookup((_hostname, callback) => {
      callback(null, [{ address: "198.18.0.1", family: 4 }]);
    });

    const result = new Promise<LookupAddress[]>((resolve, reject) => {
      lookup(
        "198.18.0.1",
        { all: true } as LookupOptions,
        (error, addresses) => {
          if (error !== null) {
            reject(error);

            return;
          }

          resolve(addresses as LookupAddress[]);
        },
      );
    });

    await expect(result).rejects.toThrow(/non-public address 198\.18\.0\.1/u);
  });

  it("fetches a marketplace catalog when hostname DNS resolves to Fake-IP", async () => {
    const lookup = createPublicMarketplaceLookup((_hostname, callback) => {
      callback(null, [{ address: "198.18.0.42", family: 4 }]);
    });

    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"plugins":[]}');
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;

    try {
      const fetchMarketplace = createPublicMarketplaceFetch({
        lookup,
        request: (url, options, callback) => {
          let resolvedAddress = "";
          options.lookup?.(url.hostname, {}, (error, address) => {
            if (error !== null) {
              throw error;
            }

            resolvedAddress = address as string;
          });
          expect(resolvedAddress).toBe("198.18.0.42");

          return httpRequest(
            { ...options, host: "127.0.0.1", port, path: url.pathname },
            callback,
          );
        },
      });

      const response = await fetchMarketplace(
        "https://getomnyo.app/marketplace/v2/marketplace.json",
        { method: "GET" },
      );

      expect(await response.json()).toEqual({ plugins: [] });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("refuses registry JSON before an oversized body is read", async () => {
    const response = new Response("{}", {
      headers: { "content-length": "1025" },
    });

    await expect(
      boundedResponseJson(response, 1024, "npm registry metadata"),
    ).rejects.toThrow(/exceeds 1024 bytes/u);
  });

  it("settles a bodyless response so a late timeout cannot abort the socket", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(304);
      response.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const socketErrors: Error[] = [];
    const controller = new AbortController();
    let finishRequest!: () => void;

    const requestClosed = new Promise<void>((resolve) => {
      finishRequest = resolve;
    });

    const fetchMarketplace = createPublicMarketplaceFetch({
      request: (url, options, callback) => {
        const outgoing = httpRequest(
          { ...options, host: "127.0.0.1", port, path: url.pathname },
          callback,
        );

        outgoing.once("close", finishRequest);
        outgoing.on("socket", (socket) => {
          socket.on("error", (error: Error) => socketErrors.push(error));
        });

        return outgoing;
      },
    });

    try {
      const response = await fetchMarketplace(
        "https://marketplace.test/marketplace.json",
        {
          method: "GET",
          headers: new Headers({ accept: "application/json" }),
          signal: controller.signal,
        },
      );

      expect(response.status).toBe(304);
      await response.body?.cancel();
      await requestClosed;
      controller.abort(new DOMException("Late timeout", "TimeoutError"));
      expect(socketErrors).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
