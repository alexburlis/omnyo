import { describe, expect, it } from "vitest";
import {
  appManagedEnvFileSchema,
  parseAppManagedConfig,
} from "../src/managed-app-config.js";

describe("Omnyo managed environment parsing", () => {
  it("parses canonical configuration keys without mutating its input", () => {
    const input = {
      config: {
        OMNYO_APP_URL: "http://127.0.0.1:4840",
        OMNYO_LOG_LEVEL: "debug",
      },
    };

    const original = structuredClone(input);
    expect(parseAppManagedConfig(input)).toEqual({
      config: {
        OMNYO_APP_URL: "http://127.0.0.1:4840",
        OMNYO_LOG_LEVEL: "debug",
      },
    });
    expect(input).toEqual(original);
  });

  it("parses managed env files preserving user variables", () => {
    const input = {
      env: {
        OMNYO_SERVER_PORT: "4840",
        USER_CHOICE: "unchanged",
      },
    };

    const original = structuredClone(input);
    expect(appManagedEnvFileSchema.parse(input)).toEqual(input);
    expect(input).toEqual(original);
  });

  it("refuses malformed saved values and unknown structured config keys", () => {
    expect(() =>
      parseAppManagedConfig({ config: { OMNYO_LOG_LEVEL: 12 } }),
    ).toThrow();
    expect(() =>
      appManagedEnvFileSchema.parse({ env: { OMNYO_SERVER_PORT: 12 } }),
    ).toThrow();
    expect(() =>
      parseAppManagedConfig({ config: { userSetting: "unsupported" } }),
    ).toThrow();
  });
});
