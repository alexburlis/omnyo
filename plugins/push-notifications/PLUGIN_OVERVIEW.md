Notify when a chat finishes, needs input (even mid-turn), or errors in Settings → Push notifications.

## Delivery

Mobile gets Expo push when closed; failures reach `status` and Sentry. On iPhone and Mac, each chat event shows one notification with Chime's selected sound; the open focused chat stays quiet, and Silent Mode and Focus apply.

Focused browser, Windows, and Linux windows show input/error cards beside the sidebar without OS permission until opened, resolved, or deferred (**Later**); narrow windows overlay one card for 8 s (paused on hover/focus). Questions with 2–4 choices answer in one tap. Finished chats highlight their row and, unless open, send a system notification (never the bell), waiting up to 30 s for a reply suggestion (5 s to start). Hover/focus/touch reveals **Open chat**/**Later**; questions and **Continue** act in place.

Background web needs an open HTTPS/localhost tab and permission; desktop needs the app running (closing the last window quits on Windows/Linux). Mobile WebViews use mobile push only.

Thread levels are `all`, `input-only` (no finished turns), and `muted`, inheriting `childLevel` or `defaultLevel` with ancestor caps. Clicking opens its thread; events combine (questions first), read/archived/deleted/hidden threads stay silent, and same-origin tabs dedupe.

## Thread menu

Unarchived threads offer a **Notifications** menu (Default, All activity, Needs input only, Muted), persisting only `{ "notifications": { "own" } }` overrides while parent limits stay live.

## Settings

- `mobileEnabled`, `webEnabled`, `desktopEnabled`, `mobileOnlyWhenAway` (wait for desktop inactivity): default true.
- `defaultLevel`: any level; default `all`.
- `childLevel`: `inherit` or any level; default `input-only`.
- `expoPushUrl`: mobile relay, default `https://exp.host/--/api/v2/push/send`.

Switches save per server. **Allow notifications** grants permission; **Send test notification** confirms queueing only.

## CLI and SDK

Use `omnyo push-notifications` with:

- `list`: registered mobile devices (redacted tokens).
- `add --token <expo-push-token> --platform <ios|android> --label <label>`: register or refresh a device.
- `remove <id>`: remove a device.
- `status`: settings, device count and last mobile send.
- `test <web|desktop>`: queue a test; fails if the channel is off.
- `thread <thread> [--level inherit|all|input-only|muted]`: resolved level and source; `--level` sets it.

All commands accept `--json`.

SDK settings match; `sdk.plugins.callRpc` supports `notifications.test` (`{ channel }`), `threadNotifications.list` (`{ threadIds }`, ≤200) and `threadNotifications.set` (`{ threadId, level }`).

## Durable script notifications

Automation stdout skips notify; scripts queue notices. Automations queues `automation-failure:<runId>` on first failure or auto-pause:

```sh
omnyo plugin rpc call push-notifications notifications.send --input-file notice.json --json
```

Input: `{ "id": "upstream:<id>", "title": "Update", "body": "Review it." }` (ID ≤200 chars `[A-Za-z0-9._:-]`, title ≤80, body ≤500; reusing an ID requires identical content).

Receipt: `{ "id", "status": "queued" | "dispatched" | "expired", "duplicate", "durable": true, "acceptedTargetCount" }`. Notices wait 24 h for enabled web/desktop clients (Notification API, never mobile push); offline, disabled, denied, or errored clients leave them pending. Dispatched means client ack, not OS display. Clients drain on mount, reconnect, focus, visibility, and notification signals, then call `notifications.ack` (`notifications.pending({ channel })` or `{}` lists pending notices). Receipts purge 15 min after a 2-day expiry.

## Credits

Thanks to Michael Yong and contributors for the original [bb plugin](https://github.com/get-bb/bb/tree/main/plugins/push-notifications), [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.
