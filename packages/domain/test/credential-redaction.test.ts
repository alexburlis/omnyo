/// <reference types="node" />

import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_REDACTION_MARKER,
  CredentialRedactionError,
  redactCredentialPayload,
  redactCredentialText,
} from "../src/credential-redaction.js";

function shaped(...parts: string[]): string {
  return parts.join("");
}

describe("credential payload redaction", () => {
  it.each([
    [
      "a private key block",
      shaped(
        "-----BEGIN ",
        "PRIVATE KEY-----\nabc\n-----END ",
        "PRIVATE KEY-----",
      ),
    ],
    ["a provider key", shaped("sk", "-", "x".repeat(12))],
    ["a GitHub token", shaped("gh", "p_", "x".repeat(12))],
    ["a GitHub fine-grained token", shaped("github", "_pat_", "x".repeat(12))],
    ["a Slack token", shaped("xo", "xb-", "x".repeat(12))],
    ["an Omnyo token", shaped("bb", "de_", "x".repeat(12))],
    ["an AWS access key id", shaped("AK", "IA", "X".repeat(16))],
    ["a JWT", shaped("ey", "Jhbg", ".", "e30", ".", "sig")],
    ["a bearer value", shaped("bear", "er ", "opaque-fixture")],
  ])("removes %s from nested strings", (_label, secret) => {
    const value = { outer: [{ text: `before ${secret} after` }] };

    expect(JSON.stringify(redactCredentialPayload(value))).not.toContain(
      secret.split(" ").at(-1),
    );
  });

  it("shares unchanged subtrees, copies changed paths and leaves the input intact", () => {
    const label = shaped("pass", "word");
    const untouched = { list: [1, 2, { text: "plain" }] };
    const changed = { [label]: "fixture-value" };
    const value = { untouched, changed };

    const result = redactCredentialPayload(value);

    expect(result).not.toBe(value);
    expect(result.untouched).toBe(untouched);
    expect(result.changed).toEqual({ [label]: "[REDACTED]" });
    expect(changed[label]).toBe("fixture-value");
    expect(redactCredentialPayload(untouched)).toBe(untouched);
  });

  it("redacts inside JSON-looking strings and keeps other text", () => {
    const label = shaped("api", "Key");

    const nested = JSON.stringify({
      [label]: "fixture-value",
      note: "visible",
    });

    const result = redactCredentialPayload({
      output: nested,
      other: "[not json",
    });

    expect(JSON.parse(result.output)).toEqual({
      [label]: "[REDACTED]",
      note: "visible",
    });
    expect(result.other).toBe("[not json");
  });

  it("applies known values from a list that changes between calls", () => {
    const values = ["fixture-alpha"];

    expect(redactCredentialText("x fixture-alpha fixture-beta", values)).toBe(
      "x [REDACTED] fixture-beta",
    );

    values.push("fixture-beta");

    expect(redactCredentialText("x fixture-alpha fixture-beta", values)).toBe(
      "x [REDACTED] [REDACTED]",
    );
  });

  it("redacts with a frozen known-value list on every call", () => {
    const values = Object.freeze(["fixture-alpha"]);

    expect(redactCredentialPayload({ text: "fixture-alpha" }, values)).toEqual({
      text: "[REDACTED]",
    });
    expect(
      redactCredentialPayload({ text: "fixture-alpha again" }, values),
    ).toEqual({ text: "[REDACTED] again" });
  });
});

describe("credential text redaction", () => {
  it("does not block on a long non-credential token before an assignment", () => {
    const require = createRequire(import.meta.url);
    const source = new URL("../src/credential-redaction.ts", import.meta.url);

    const script = `
      import { redactCredentialText } from ${JSON.stringify(source.href)};
      const input = "a".repeat(200_000) + " visible=value";
      if (redactCredentialText(input) !== input) process.exitCode = 1;
    `;

    const result = spawnSync(
      process.execPath,
      [
        "--import",
        require.resolve("tsx/esm"),
        "--input-type=module",
        "-e",
        script,
      ],
      { timeout: 2_000, encoding: "utf8" },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  });

  it.each(["TOKEN", "123TOKEN", "_123.TOKEN", "api-key", "'password'"])(
    "preserves redaction for the label %s",
    (label) => {
      expect(redactCredentialText(`${label}=fixture`)).toBe(
        `${label}=[REDACTED]`,
      );
    },
  );

  it("keeps public fields and ordinary assignments visible", () => {
    const input = "PUBLIC_TOKEN=visible ordinary.field=value 12345=number";

    expect(redactCredentialText(input)).toBe(input);
  });

  it("redacts sensitive JSON object keys and non-string primitive values while keeping numeric counters", () => {
    const providerKey = shaped("sk", "-", "1234567890abcdef");
    expect(redactCredentialText(`{"${providerKey}":1}`)).toBe(
      '{"[REDACTED]":1}',
    );
    expect(
      redactCredentialText('{"MY_SUPER_SECRET":true}', ["MY_SUPER_SECRET"]),
    ).toBe('{"[REDACTED]":"[REDACTED]"}');
    expect(
      redactCredentialText('{"KNOWN_ALPHA_MARKER":true}', [
        "KNOWN_ALPHA_MARKER",
      ]),
    ).toBe('{"[REDACTED]":true}');
    expect(redactCredentialText('{"password":123456,"token":999888777}')).toBe(
      '{"password":"[REDACTED]","token":"[REDACTED]"}',
    );

    const payload = redactCredentialPayload({
      [providerKey]: 1,
      password: 123456,
      secret: false,
      tokens: [111222, true],
      token: { value: "secret", usage: 42 },
      credentials: { nested: { value: "secret" }, count: 7 },
      tokenUsage: 42,
    });

    expect(payload).toEqual({
      "[REDACTED]": 1,
      password: "[REDACTED]",
      secret: "[REDACTED]",
      tokens: ["[REDACTED]", "[REDACTED]"],
      token: { value: "[REDACTED]", usage: 42 },
      credentials: { nested: { value: "[REDACTED]" }, count: 7 },
      tokenUsage: 42,
    });

    const unchangedJson =
      '{\n  "message": "build passed", "tokenUsage": 42\n}\n';

    expect(redactCredentialText(unchangedJson)).toBe(unchangedJson);
  });

  it("does not discard plain-text redactions when JSON traversal leaves the decoded structure unchanged", () => {
    const spanSecret = '"alpha":1';
    const redacted = redactCredentialText('{"alpha":1,"beta":2}', [spanSecret]);

    expect(redacted).not.toContain(spanSecret);
    expect(redacted).toContain("[REDACTED]");
  });

  it.each([
    ["Basic", "Authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
    [
      "Token",
      "Authorization: Token ghp_fixture_secret_value",
      "ghp_fixture_secret_value",
    ],
    [
      "ApiKey",
      "Authorization: ApiKey fixture-api-key-value",
      "fixture-api-key-value",
    ],
    [
      "Digest",
      'Authorization: Digest username="alice", realm="omnyo", nonce="n1", response="deadbeef1234"',
      "deadbeef1234",
    ],
    [
      "AWS4-HMAC-SHA256",
      "Authorization: AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261128/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=fe5f80f77d5fa3beca038a248ff027d0",
      "fe5f80f77d5fa3beca038a248ff027d0",
    ],
  ])(
    "redacts full %s Authorization header credentials",
    (_scheme, header, leaked) => {
      const text = `${header}\nHost: example.com`;
      const redacted = redactCredentialText(text);

      expect(redacted).not.toContain(leaked);
      expect(redacted).toContain("Host: example.com");
      expect(redacted).toBe("Authorization: [REDACTED]\nHost: example.com");
    },
  );

  it("redacts quoted authorization parameters and cookies with padded separators", () => {
    const authorization =
      'Authorization: Digest username="Alice, Inc." ,\t realm="Omnyo", nonce="a\\\"b"\nHost: example.com';

    const cookies =
      'Set-Cookie: session="fixture, secret" ;\t Expires=Wed, 21 Oct 2026 07:28:00 GMT; Secure; HttpOnly, next=YWJjZA==\nHost: example.com';

    expect(redactCredentialText(authorization)).toBe(
      "Authorization: [REDACTED]\nHost: example.com",
    );
    expect(redactCredentialText(cookies)).toBe(
      "Set-Cookie: [REDACTED]\nHost: example.com",
    );
  });

  it("redacts every key-value pair in Cookie and Set-Cookie headers", () => {
    const cookieHeader =
      "Cookie: pref=dark; __Host-omnyo-gate=supersecret; sid=secret-session-id\nHost: example.com";

    const redactedCookie = redactCredentialText(cookieHeader);

    expect(redactedCookie).not.toContain("supersecret");
    expect(redactedCookie).not.toContain("secret-session-id");
    expect(redactedCookie).toBe("Cookie: [REDACTED]\nHost: example.com");

    const setCookieHeader =
      "Set-Cookie: __Host-omnyo-gate=supersecret; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Secure; SameSite=Lax\nContent-Type: text/plain";

    const redactedSetCookie = redactCredentialText(setCookieHeader);

    expect(redactedSetCookie).not.toContain("supersecret");
    expect(redactedSetCookie).toBe(
      "Set-Cookie: [REDACTED]\nContent-Type: text/plain",
    );

    const curlCookie =
      "curl -H 'Cookie: pref=dark; __Host-omnyo-gate=supersecret' https://example.com";

    const redactedCurl = redactCredentialText(curlCookie);

    expect(redactedCurl).not.toContain("supersecret");
    expect(redactedCurl).toBe(
      "curl -H 'Cookie: [REDACTED]' https://example.com",
    );
  });

  it("preserves benign JSON-prefixed messages and logs while redacting mixed and malformed secret payloads", () => {
    const rateLimited =
      '{"error":"rate_limited"} https://alexb.omnyo.link/preview/prv_16c8531e5ff448f3800f7d00e689bccd/';

    expect(redactCredentialText(rateLimited)).toBe(rateLimited);
    expect(
      redactCredentialPayload(
        { text: rateLimited },
        [],
        { invalidJsonText: "withhold" },
      ),
    ).toEqual({ text: rateLimited });

    const tokenProse = '{"error":"rate_limited"} why did my token fail?';

    expect(redactCredentialText(tokenProse)).toBe(tokenProse);
    expect(
      redactCredentialPayload(
        { text: tokenProse },
        [],
        { invalidJsonText: "withhold" },
      ),
    ).toEqual({ text: tokenProse });

    expect(
      redactCredentialText('{"error":"rate_limited"} token=secret-value'),
    ).toBe(`{"error":"rate_limited"} token=${CREDENTIAL_REDACTION_MARKER}`);

    expect(
      redactCredentialText('{"token":{"value":"opaque-secret"}} check this'),
    ).toBe(`{"token":{"value":"${CREDENTIAL_REDACTION_MARKER}"}} check this`);

    expect(redactCredentialText("[1/3] Building")).toBe("[1/3] Building");
    expect(
      redactCredentialPayload(
        { output: "[1/3] Building" },
        [],
        { invalidJsonText: "withhold" },
      ),
    ).toEqual({ output: "[1/3] Building" });

    for (const malformed of [
      '{"token":{"value":"opaque"}',
      '{"credentials":{"value":"opaque"',
      '{"\\u0070assword":{"value":"opaque"',
      '[{"password":"secret"}\ncommand completed]',
    ]) {
      expect(() => redactCredentialText(malformed)).toThrow(
        CredentialRedactionError,
      );
      expect(
        redactCredentialPayload(
          { output: malformed },
          [],
          { invalidJsonText: "withhold" },
        ),
      ).toEqual({
        output: "[Content withheld: this text could not be safely displayed]",
      });
    }

    const ndjson = Array.from({ length: 100 }, (_, index) =>
      JSON.stringify({
        line: index,
        token: { value: `secret-${index}` },
      }),
    ).join("\n");

    const redactedNdjson = redactCredentialText(ndjson);
    expect(redactedNdjson).not.toContain("secret-");
    expect(redactedNdjson.split("\n")).toHaveLength(100);
    expect(JSON.parse(redactedNdjson.split("\n")[99]!)).toEqual({
      line: 99,
      token: { value: CREDENTIAL_REDACTION_MARKER },
    });
  });
});
