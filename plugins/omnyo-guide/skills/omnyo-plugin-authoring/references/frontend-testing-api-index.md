# Frontend testing API symbol index

Use the app entrypoint for `app.tsx` tests.
Use the host entrypoint for host-worker tests.
Read `testing.md` for examples and fidelity limits.

## `@omnyo/plugin-sdk/testing/app`

- `RpcCall`
- `SdkCall`
- `PluginSdkTestFakes`
- `NavigateCall`
- `ExperimentalFixedTabOpenCall`
- `ComposerLog`
- `ExperimentalTestActionHistory` — `slot.inspection.experimental_actionHistory`:
  `undoLabels` and `redoLabels`, oldest first, and `undo()` and `redo()`, which
  replay the newest entry the way Cmd+Z and Cmd+Shift+Z do
- `ThreadGroupActionCall` — a recorded group, rename, ungroup, or move call in
  `slot.inspection.experimental_threadGroupActionCalls`
- `SidebarActionCall` — legacy recorded sidebar action call shape on test harness inspection
- `TestThreadActionsResolver` — what `renderSlot` `options.threadActions` returns for
  `experimental_useThreadActions(thread)` and the fake thread menus; receives
  the caller's `requestRename`
- `installTestPluginRuntime`
- `installTestPluginResourceRuntime`
- `CapturedPluginApp`
- `PluginAppSource`
- `loadPluginApp`
- `ContentScriptTestMountOptions`
- `ContentScriptThreadRowStatusCall`
- `MountedPluginContentScripts`
- `mountPluginContentScripts`
- `PluginRpcTestHandlers`
- `RenderSlotOptions` — set `threadInspector` for inspector state and `projectScope` for the selected project
- `RenderedSlotBehaviorDrivers`
- `RenderedSlotInspectionState`
- `RenderedSlotLifecycleControls`
- `RenderedSlot`
- `renderSlot`

## `@omnyo/plugin-sdk/testing/host`

- `ExperimentalHostHarnessSignal`
- `ExperimentalCreateHostEntryHarnessOptions`
- `ExperimentalHostEntryHarness`
- `experimental_createHostEntryHarness`

The app harness records `experimental_openPaneBeside` under `navigateCalls`
with the same destination options passed to `experimental_usePaneContentDrag`.
