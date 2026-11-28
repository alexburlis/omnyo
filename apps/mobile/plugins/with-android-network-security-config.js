const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
} = require("expo/config-plugins");

const { mkdir, writeFile } = require("node:fs/promises");

const path = require("node:path");

const DEFAULT_CLEARTEXT_DOMAINS = Object.freeze([
  { domain: "localhost", includeSubdomains: true },
  { domain: "127.0.0.1", includeSubdomains: false },
  { domain: "10.0.2.2", includeSubdomains: false },
  { domain: "10.0.3.2", includeSubdomains: false },
  { domain: "local", includeSubdomains: true },
  { domain: "lan", includeSubdomains: true },
  { domain: "home.arpa", includeSubdomains: true },
  { domain: "internal", includeSubdomains: true },
]);

const VALID_HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/u;

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

function normalizeCleartextHost(raw) {
  const trimmed = String(raw).trim();

  if (trimmed.length === 0) return null;

  let host = trimmed;

  if (trimmed.includes("://")) {
    try {
      host = new URL(trimmed).hostname;
    } catch {
      throw new Error(`Invalid Android cleartext host URL: ${trimmed}`);
    }
  }

  host = host.replace(/^\[|\]$/gu, "").toLowerCase();

  if (!VALID_HOST_PATTERN.test(host) || host.includes("..")) {
    throw new Error(`Invalid Android cleartext host: ${trimmed}`);
  }

  return host;
}

function parseExtraCleartextHosts(rawHosts) {
  const items = Array.isArray(rawHosts)
    ? rawHosts
    : typeof rawHosts === "string"
      ? rawHosts.split(",")
      : [];

  const seen = new Set(DEFAULT_CLEARTEXT_DOMAINS.map((entry) => entry.domain));
  const extra = [];

  for (const item of items) {
    const host = normalizeCleartextHost(item);

    if (host === null || seen.has(host)) continue;
    seen.add(host);
    extra.push({
      domain: host,
      includeSubdomains: !IPV4_PATTERN.test(host),
    });
  }

  return extra;
}

function buildAndroidNetworkSecurityConfigXml(extraHosts = []) {
  const entries = [
    ...DEFAULT_CLEARTEXT_DOMAINS,
    ...parseExtraCleartextHosts(extraHosts),
  ];

  const domainLines = entries.map(
    ({ domain, includeSubdomains }) =>
      `    <domain includeSubdomains="${includeSubdomains ? "true" : "false"}">${domain}</domain>`,
  );

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<network-security-config>",
    '  <base-config cleartextTrafficPermitted="false">',
    "    <trust-anchors>",
    '      <certificates src="system" />',
    "    </trust-anchors>",
    "  </base-config>",
    '  <domain-config cleartextTrafficPermitted="true">',
    ...domainLines,
    "  </domain-config>",
    "</network-security-config>",
    "",
  ].join("\n");
}

function withAndroidNetworkSecurityConfig(config, options = {}) {
  const extraHosts =
    options?.cleartextHosts ?? process.env.OMNYO_ANDROID_CLEARTEXT_HOSTS ?? [];

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const directory = path.join(
        mod.modRequest.platformProjectRoot,
        "app/src/main/res/xml",
      );

      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "network_security_config.xml"),
        buildAndroidNetworkSecurityConfigXml(extraHosts),
        "utf8",
      );

      return mod;
    },
  ]);

  return withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      mod.modResults,
    );

    application.$["android:networkSecurityConfig"] =
      "@xml/network_security_config";
    application.$["android:usesCleartextTraffic"] = "false";

    return mod;
  });
}

withAndroidNetworkSecurityConfig.buildAndroidNetworkSecurityConfigXml =
  buildAndroidNetworkSecurityConfigXml;

withAndroidNetworkSecurityConfig.parseExtraCleartextHosts =
  parseExtraCleartextHosts;

module.exports = withAndroidNetworkSecurityConfig;
