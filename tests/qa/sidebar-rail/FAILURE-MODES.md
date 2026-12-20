# Sidebar column browser proof

The owner is the real AppSidebar with its built app CSS in the existing isolated
frontend-loading fixture. This proof adds no production export or runtime flag.
The existing Usage component tests retain ownership of credit confirmation,
saved reset attempts, expand/collapse and provider refresh behavior.

These failures must be observable in Chrome:

- The app strip spans the column and can wrap above the chat list on desktop.
  The phone drawer keeps its tab bar below the chat list.
- The chat list must never overlap the foot, and nothing may leave the sidebar
  sideways.
- A taller plugin card above the foot must not move the foot.
- Usage and Resources must be reachable from the strip, the desktop title
  menu or the Tools launcher at desktop and narrow widths.
- Neither plugin may insert its panel into the sidebar.
- Usage must retain weekly bars and its account detail control.
- Resources must retain its dashboard and the exact running/queued fixture counts.
- The narrow viewport must remain free of horizontal page overflow.

`column-layout.mjs` measures the rendered column and checks its geometry.
The Usage plugin's own tests own how its foot readings look.

`proof.mjs` exports `installSidebarRailPluginFixtures` and
`runSidebarRailProof`. The parent owns Chrome and the local HTTP fixture.
Install the fixture routes on a fresh page before its first navigation, using
the actual newly built Usage and Resources app directories. After navigation
to the seeded thread, run the proof. It writes a JSON report and screenshots
to a new evidence directory, then removes only its own temporary DOM child.

Example inside the existing frontend fixture, after timing has finished:

```js
const rail = await import(absoluteProofModule);
const fixture = await rail.installSidebarRailPluginFixtures(page, {
  usageDirectory: absoluteUsageBundleDirectory,
  resourcesDirectory: absoluteResourcesBundleDirectory,
});
await page.goto(origin + threadPath);
await rail.runSidebarRailProof(page, absoluteEvidenceDirectory, fixture);
```

The RPC replies are explicitly synthetic, read-only UI data. These checks do not
submit resource jobs, call a provider, redeem a credit, activate a plugin or
establish native UI behavior. Non-loopback requests remain blocked by the owning
frontend fixture. The parent binds the app build and records baseline/candidate
results; a candidate pass alone is not a reproduced regression.

The parent Vitest harness imports `pluginListResponseSchema` from `@omnyo/server-contract` and passes `validateRegistry: body => pluginListResponseSchema.parse(body)` to the installer. The response must validate before plugin loading; the fixture performs only read-only snapshot and overview calls.
