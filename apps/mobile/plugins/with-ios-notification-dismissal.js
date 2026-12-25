const { withAppDelegate } = require("expo/config-plugins");

const MARKER = "// omnyo-ios-notification-dismissal";

function patchAppDelegateForIosNotificationDismissal(
  contents,
  language = "swift",
) {
  if (language !== "swift") {
    throw new Error(
      `with-ios-notification-dismissal only supports Swift AppDelegate (got ${language})`,
    );
  }

  if (contents.includes(MARKER)) {
    return contents;
  }

  let updated = contents;

  if (!/^\s*import\s+UserNotifications\b/mu.test(updated)) {
    const importAnchor =
      /^([ \t]*(?:import\s+UIKit|(?:internal\s+)?import\s+Expo).*)$/mu;

    if (!importAnchor.test(updated)) {
      throw new Error(
        "with-ios-notification-dismissal: could not locate import anchor in AppDelegate.swift",
      );
    }

    updated = updated.replace(importAnchor, "$1\nimport UserNotifications");
  }

  const classAnchor = /^([ \t]*(?:@\w+\s+)*class\s+AppDelegate\b[^{]*\{)$/mu;

  if (!classAnchor.test(updated)) {
    throw new Error(
      "with-ios-notification-dismissal: could not locate class AppDelegate in AppDelegate.swift",
    );
  }

  const injection = [
    "$1",
    `  ${MARKER}`,
    "  private enum OmnyoDismissScope: Sendable {",
    "    case all",
    "    case kinds(Set<String>)",
    "  }",
    "",
    "  public override func application(",
    "    _ application: UIApplication,",
    "    didReceiveRemoteNotification userInfo: [AnyHashable: Any],",
    "    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void",
    "  ) {",
    "    if Self.handleOmnyoDismissNotification(userInfo, completionHandler: completionHandler) {",
    "      return",
    "    }",
    "    super.application(application, didReceiveRemoteNotification: userInfo, fetchCompletionHandler: completionHandler)",
    "  }",
    "",
    "  private static func handleOmnyoDismissNotification(",
    "    _ userInfo: [AnyHashable: Any],",
    "    completionHandler: @escaping (UIBackgroundFetchResult) -> Void",
    "  ) -> Bool {",
    "    guard let payload = omnyoNotificationPayload(from: userInfo),",
    '          (payload["kind"] as? String) == "dismiss" else {',
    "      return false",
    "    }",
    "",
    "    var targetsByThread: [String: OmnyoDismissScope] = [:]",
    '    if let rawTargets = payload["targets"] as? [[AnyHashable: Any]] {',
    "      for entry in rawTargets {",
    '        guard let threadId = entry["threadId"] as? String, !threadId.isEmpty else {',
    "          continue",
    "        }",
    '        if let rawKinds = entry["kinds"] as? [String], !rawKinds.isEmpty {',
    "          let kindSet = Set(rawKinds)",
    "          if let existing = targetsByThread[threadId] {",
    "            if case .kinds(let existingKinds) = existing {",
    "              targetsByThread[threadId] = .kinds(existingKinds.union(kindSet))",
    "            }",
    "          } else {",
    "            targetsByThread[threadId] = .kinds(kindSet)",
    "          }",
    "        } else {",
    "          targetsByThread[threadId] = .all",
    "        }",
    "      }",
    "    }",
    "",
    "    if targetsByThread.isEmpty {",
    '      if let threadIds = payload["threadIds"] as? [String] {',
    "        for threadId in threadIds where !threadId.isEmpty {",
    "          targetsByThread[threadId] = .all",
    "        }",
    '      } else if let threadId = payload["threadId"] as? String, !threadId.isEmpty {',
    "        targetsByThread[threadId] = .all",
    "      }",
    "    }",
    "",
    "    guard !targetsByThread.isEmpty else {",
    "      DispatchQueue.main.async {",
    "        completionHandler(.noData)",
    "      }",
    "      return true",
    "    }",
    "",
    '    let dismissServerUrl = omnyoNormalizedServerUrl(payload["serverUrl"] as? String)',
    "    let capturedTargets = targetsByThread",
    "    let center = UNUserNotificationCenter.current()",
    "    center.getDeliveredNotifications { notifications in",
    "      var matchingIds: [String] = []",
    "      for notification in notifications {",
    "        guard let deliveredPayload = omnyoNotificationPayload(from: notification.request.content.userInfo),",
    '              let deliveredThreadId = deliveredPayload["threadId"] as? String,',
    "              let scope = capturedTargets[deliveredThreadId] else {",
    "          continue",
    "        }",
    '        let deliveredServerUrl = omnyoNormalizedServerUrl(deliveredPayload["serverUrl"] as? String)',
    "        if let dismissServerUrl, let deliveredServerUrl, dismissServerUrl != deliveredServerUrl {",
    "          continue",
    "        }",
    "        if case .kinds(let allowedKinds) = scope {",
    '          guard let deliveredKind = deliveredPayload["kind"] as? String,',
    "                allowedKinds.contains(deliveredKind) else {",
    "            continue",
    "          }",
    "        }",
    "        matchingIds.append(notification.request.identifier)",
    "      }",
    "",
    "      if !matchingIds.isEmpty {",
    "        center.removeDeliveredNotifications(withIdentifiers: matchingIds)",
    "      }",
    "      let result: UIBackgroundFetchResult = matchingIds.isEmpty ? .noData : .newData",
    "      DispatchQueue.main.async {",
    "        completionHandler(result)",
    "      }",
    "    }",
    "",
    "    return true",
    "  }",
    "",
    "  private static func omnyoNotificationPayload(from userInfo: [AnyHashable: Any]) -> [AnyHashable: Any]? {",
    '    if let body = userInfo["body"] as? [AnyHashable: Any] {',
    "      return body",
    "    }",
    '    if let bodyString = userInfo["body"] as? String,',
    "       let data = bodyString.data(using: .utf8),",
    "       let parsed = try? JSONSerialization.jsonObject(with: data) as? [AnyHashable: Any] {",
    "      return parsed",
    "    }",
    "    return userInfo",
    "  }",
    "",
    "  private static func omnyoNormalizedServerUrl(_ raw: String?) -> String? {",
    "    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {",
    "      return nil",
    "    }",
    "    var components = URLComponents(string: trimmed)",
    "    if let scheme = components?.scheme {",
    "      components?.scheme = scheme.lowercased()",
    "    }",
    "    if let host = components?.host {",
    "      components?.host = host.lowercased()",
    "    }",
    "    let normalized = components?.string ?? trimmed",
    "    var end = normalized.endIndex",
    '    while end > normalized.startIndex && normalized[normalized.index(before: end)] == "/" {',
    "      end = normalized.index(before: end)",
    "    }",
    "    return end == normalized.startIndex ? nil : String(normalized[..<end])",
    "  }",
  ].join("\n");

  return updated.replace(classAnchor, injection);
}

function withIosNotificationDismissal(config) {
  return withAppDelegate(config, (mod) => {
    mod.modResults.contents = patchAppDelegateForIosNotificationDismissal(
      mod.modResults.contents,
      mod.modResults.language,
    );

    return mod;
  });
}

withIosNotificationDismissal.patchAppDelegateForIosNotificationDismissal =
  patchAppDelegateForIosNotificationDismissal;

module.exports = withIosNotificationDismissal;
