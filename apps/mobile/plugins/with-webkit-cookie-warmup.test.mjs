import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import appConfig from "../app.config.js";
import withWebKitCookieWarmup from "./with-webkit-cookie-warmup.js";

const { patchAppDelegateForWebKitWarmup } = withWebKitCookieWarmup;

const SAMPLE_SWIFT_APP_DELEGATE = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

test("patchAppDelegateForWebKitWarmup injects WebKit warmup and is idempotent", () => {
  const once = patchAppDelegateForWebKitWarmup(SAMPLE_SWIFT_APP_DELEGATE);

  assert.match(once, /^import WebKit$/mu);
  assert.match(once, /private var webKitWarmupView: WKWebView\?/u);
  assert.match(once, /let warmupView = WKWebView\(frame: \.zero\)/u);
  assert.match(once, /warmupView\.loadHTMLString\("", baseURL: nil\)/u);
  assert.equal(patchAppDelegateForWebKitWarmup(once), once);
});

test("patchAppDelegateForWebKitWarmup throws on missing anchors or unsupported language", () => {
  assert.throws(
    () => patchAppDelegateForWebKitWarmup("import UIKit\nclass Other {}\n"),
    /class AppDelegate/u,
  );
  assert.throws(
    () => patchAppDelegateForWebKitWarmup(SAMPLE_SWIFT_APP_DELEGATE, "objc"),
    /Swift AppDelegate/u,
  );
});

test("app.json and app.config.js include the WebKit cookie warmup plugin across variants", () => {
  const appJson = JSON.parse(
    readFileSync(new URL("../app.json", import.meta.url), "utf8"),
  );

  assert.equal(
    appJson.expo.plugins.includes("./plugins/with-webkit-cookie-warmup"),
    true,
  );

  const prevVariant = process.env.OMNYO_MOBILE_VARIANT;

  try {
    process.env.OMNYO_MOBILE_VARIANT = "production";
    const resolved = appConfig({ config: appJson.expo });
    assert.equal(
      resolved.plugins.includes("./plugins/with-webkit-cookie-warmup"),
      true,
    );
  } finally {
    if (prevVariant === undefined) {
      delete process.env.OMNYO_MOBILE_VARIANT;
    } else {
      process.env.OMNYO_MOBILE_VARIANT = prevVariant;
    }
  }
});
