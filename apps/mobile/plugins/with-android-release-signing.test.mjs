import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import appConfig from "../app.config.js";
import withAndroidReleaseSigning from "./with-android-release-signing.js";

const { patchAndroidReleaseSigningGradle } = withAndroidReleaseSigning;

const SAMPLE_BUILD_GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

test("patchAndroidReleaseSigningGradle injects release signing config and is idempotent", () => {
  const once = patchAndroidReleaseSigningGradle(SAMPLE_BUILD_GRADLE);

  assert.match(once, /OMNYO_ANDROID_KEYSTORE_PATH/u);
  assert.match(once, /OMNYO_ANDROID_REQUIRE_RELEASE_SIGNING/u);
  assert.match(
    once,
    /signingConfig hasReleaseSigning \? signingConfigs\.release : signingConfigs\.debug/u,
  );
  assert.equal(patchAndroidReleaseSigningGradle(once), once);
});

test("app.config.js public variant configures com.omnyohq.app, versionCode, and release signing plugin", () => {
  const appJson = JSON.parse(
    readFileSync(new URL("../app.json", import.meta.url), "utf8"),
  );

  const prev = {
    variant: process.env.OMNYO_MOBILE_VARIANT,
    version: process.env.OMNYO_PUBLIC_MOBILE_VERSION,
    code: process.env.OMNYO_PUBLIC_ANDROID_VERSION_CODE,
  };

  try {
    process.env.OMNYO_MOBILE_VARIANT = "public";
    process.env.OMNYO_PUBLIC_MOBILE_VERSION = "1.0.350";
    process.env.OMNYO_PUBLIC_ANDROID_VERSION_CODE = "100350";

    const resolved = appConfig({ config: appJson.expo });

    assert.equal(resolved.name, "Omnyo");
    assert.equal(resolved.version, "1.0.350");
    assert.equal(resolved.android.package, "com.omnyohq.app");
    assert.equal(resolved.android.versionCode, 100350);
    assert.equal(
      resolved.plugins.includes("./plugins/with-android-release-signing"),
      true,
    );
    assert.equal(resolved.android.intentFilters.length > 0, true);
  } finally {
    for (const [envKey, oldVal] of [
      ["OMNYO_MOBILE_VARIANT", prev.variant],
      ["OMNYO_PUBLIC_MOBILE_VERSION", prev.version],
      ["OMNYO_PUBLIC_ANDROID_VERSION_CODE", prev.code],
    ]) {
      if (oldVal === undefined) {
        delete process.env[envKey];
      } else {
        process.env[envKey] = oldVal;
      }
    }
  }
});
