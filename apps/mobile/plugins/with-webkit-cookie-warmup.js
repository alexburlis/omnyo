const { withAppDelegate } = require("expo/config-plugins");

const MARKER = "// omnyo-webkit-cookie-warmup";

function patchAppDelegateForWebKitWarmup(contents, language = "swift") {
  if (language !== "swift") {
    throw new Error(
      `with-webkit-cookie-warmup only supports Swift AppDelegate (got ${language})`,
    );
  }

  if (contents.includes(MARKER)) {
    return contents;
  }

  let updated = contents;

  if (!/^\s*import\s+WebKit\b/mu.test(updated)) {
    const importAnchor =
      /^([ \t]*(?:import\s+UIKit|(?:internal\s+)?import\s+Expo).*)$/mu;

    if (!importAnchor.test(updated)) {
      throw new Error(
        "with-webkit-cookie-warmup: could not locate import anchor in AppDelegate.swift",
      );
    }

    updated = updated.replace(importAnchor, "$1\nimport WebKit");
  }

  const classAnchor = /^([ \t]*(?:@\w+\s+)*class\s+AppDelegate\b[^{]*\{)$/mu;

  if (!classAnchor.test(updated)) {
    throw new Error(
      "with-webkit-cookie-warmup: could not locate class AppDelegate in AppDelegate.swift",
    );
  }

  updated = updated.replace(
    classAnchor,
    `$1\n  ${MARKER}\n  private var webKitWarmupView: WKWebView?`,
  );

  const launchReturnAnchor =
    /^([ \t]*)(return\s+super\.application\([^)]*didFinishLaunchingWithOptions[^)]*\))/mu;

  if (!launchReturnAnchor.test(updated)) {
    throw new Error(
      "with-webkit-cookie-warmup: could not locate didFinishLaunchingWithOptions return in AppDelegate.swift",
    );
  }

  updated = updated.replace(
    launchReturnAnchor,
    [
      `$1${MARKER}-launch`,
      "$1if webKitWarmupView == nil {",
      "$1  let warmupView = WKWebView(frame: .zero)",
      '$1  warmupView.loadHTMLString("", baseURL: nil)',
      "$1  webKitWarmupView = warmupView",
      "$1}",
      "",
      "$1$2",
    ].join("\n"),
  );

  return updated;
}

function withWebKitCookieWarmup(config) {
  return withAppDelegate(config, (mod) => {
    mod.modResults.contents = patchAppDelegateForWebKitWarmup(
      mod.modResults.contents,
      mod.modResults.language,
    );

    return mod;
  });
}

withWebKitCookieWarmup.patchAppDelegateForWebKitWarmup =
  patchAppDelegateForWebKitWarmup;

module.exports = withWebKitCookieWarmup;
