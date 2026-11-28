import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const requireFromTest = createRequire(import.meta.url);

const plugin = requireFromTest(
  "../../../plugins/with-android-network-security-config.js",
) as {
  buildAndroidNetworkSecurityConfigXml(extraHosts?: string | string[]): string;
  parseExtraCleartextHosts(
    rawHosts?: string | string[],
  ): Array<{ domain: string; includeSubdomains: boolean }>;
};

const appJson = requireFromTest("../../../app.json") as {
  expo: { plugins: unknown[] };
};

describe("Android network security config", () => {
  it("disables global cleartext traffic and registers the scoped network security config plugin", () => {
    expect(appJson.expo.plugins).toContain(
      "./plugins/with-android-network-security-config",
    );
    expect(appJson.expo.plugins).not.toContain(
      "./plugins/with-preferences-records-v1",
    );

    const buildProperties = appJson.expo.plugins.find(
      (entry): entry is [string, Record<string, unknown>] =>
        Array.isArray(entry) && entry[0] === "expo-build-properties",
    );

    expect(buildProperties?.[1]?.android).toBeUndefined();
  });

  it("permits cleartext only for local/LAN domains and configured direct-URL hosts", () => {
    const xml = plugin.buildAndroidNetworkSecurityConfigXml([
      "http://192.168.1.42:38886",
      "devbox.corp.example",
    ]);

    expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(xml).toContain('<domain-config cleartextTrafficPermitted="true">');
    expect(xml).toContain(
      '<domain includeSubdomains="true">localhost</domain>',
    );
    expect(xml).toContain(
      '<domain includeSubdomains="false">127.0.0.1</domain>',
    );
    expect(xml).toContain(
      '<domain includeSubdomains="false">10.0.2.2</domain>',
    );
    expect(xml).toContain('<domain includeSubdomains="true">local</domain>');
    expect(xml).toContain(
      '<domain includeSubdomains="false">192.168.1.42</domain>',
    );
    expect(xml).toContain(
      '<domain includeSubdomains="true">devbox.corp.example</domain>',
    );
  });

  it("rejects malformed or XML-unsafe hostnames", () => {
    expect(() =>
      plugin.buildAndroidNetworkSecurityConfigXml(["bad<host>"]),
    ).toThrow(/Invalid Android cleartext host/u);
    expect(() => plugin.buildAndroidNetworkSecurityConfigXml(["a..b"])).toThrow(
      /Invalid Android cleartext host/u,
    );
  });
});
