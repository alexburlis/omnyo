import { expect, it } from "vitest";
import { OMNYO_SERVER_HEADERS_ENV } from "../src/env-vars.js";
import { parseAppManagedConfig } from "../src/managed-app-config.js";

it("reads canonical wire headers cleanly across managed config and env boundaries", () => {
  const headers = {
    "x-omnyo-connect-machine": "principal-placeholder",
    "X-Custom-User": "opaque-user-content",
  };

  expect(
    parseAppManagedConfig({ serverHeaders: headers }).serverHeaders,
  ).toEqual(headers);
  expect(
    OMNYO_SERVER_HEADERS_ENV.parse({
      context: { homeDir: "/synthetic" },
      name: "OMNYO_SERVER_HEADERS",
      value: JSON.stringify(headers),
    }),
  ).toEqual(headers);
});

it("refuses malformed server header payloads", () => {
  expect(() =>
    OMNYO_SERVER_HEADERS_ENV.parse({
      context: { homeDir: "/synthetic" },
      name: "OMNYO_SERVER_HEADERS",
      value: "not-json",
    }),
  ).toThrow(/OMNYO_SERVER_HEADERS must be a JSON object/);
});
