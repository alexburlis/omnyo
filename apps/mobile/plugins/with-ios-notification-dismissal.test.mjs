import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import appConfig from "../app.config.js";
import withIosNotificationDismissal from "./with-ios-notification-dismissal.js";
import withWebKitCookieWarmup from "./with-webkit-cookie-warmup.js";

const { patchAppDelegateForIosNotificationDismissal } =
  withIosNotificationDismissal;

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

test("patchAppDelegateForIosNotificationDismissal injects silent push handler and is idempotent", () => {
  const once = patchAppDelegateForIosNotificationDismissal(
    SAMPLE_SWIFT_APP_DELEGATE,
  );

  assert.match(once, /^import UserNotifications$/mu);
  assert.match(once, /didReceiveRemoteNotification userInfo:/u);
  assert.match(once, /handleOmnyoDismissNotification/u);
  assert.match(once, /removeDeliveredNotifications\(withIdentifiers:/u);
  assert.match(once, /DispatchQueue\.main\.async/u);
  assert.match(once, /private enum OmnyoDismissScope: Sendable/u);
  assert.equal(patchAppDelegateForIosNotificationDismissal(once), once);
});

test("patchAppDelegateForIosNotificationDismissal chains cleanly with with-webkit-cookie-warmup", () => {
  const chained = patchAppDelegateForIosNotificationDismissal(
    patchAppDelegateForWebKitWarmup(SAMPLE_SWIFT_APP_DELEGATE),
  );

  assert.match(chained, /^import WebKit$/mu);
  assert.match(chained, /^import UserNotifications$/mu);
  assert.match(chained, /private var webKitWarmupView: WKWebView\?/u);
  assert.match(chained, /handleOmnyoDismissNotification/u);
  assert.equal(patchAppDelegateForIosNotificationDismissal(chained), chained);
  assert.equal(patchAppDelegateForWebKitWarmup(chained), chained);
});

test("patchAppDelegateForIosNotificationDismissal throws on missing anchors or unsupported language", () => {
  assert.throws(
    () =>
      patchAppDelegateForIosNotificationDismissal(
        "import UIKit\nclass Other {}\n",
      ),
    /class AppDelegate/u,
  );
  assert.throws(
    () =>
      patchAppDelegateForIosNotificationDismissal(
        "class AppDelegate: ExpoAppDelegate {}\n",
      ),
    /import anchor/u,
  );
  assert.throws(
    () =>
      patchAppDelegateForIosNotificationDismissal(
        SAMPLE_SWIFT_APP_DELEGATE,
        "objc",
      ),
    /Swift AppDelegate/u,
  );
});

test("app.json and app.config.js include the iOS notification dismissal plugin across variants", () => {
  const appJson = JSON.parse(
    readFileSync(new URL("../app.json", import.meta.url), "utf8"),
  );

  assert.equal(
    appJson.expo.plugins.includes("./plugins/with-ios-notification-dismissal"),
    true,
  );

  const prevVariant = process.env.OMNYO_MOBILE_VARIANT;

  try {
    process.env.OMNYO_MOBILE_VARIANT = "production";
    const resolved = appConfig({ config: appJson.expo });
    assert.equal(
      resolved.plugins.includes("./plugins/with-ios-notification-dismissal"),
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
