import assert from "node:assert/strict";
import test from "node:test";
import {
  curatedActionTransition,
  draftError,
  draftFocusRequest,
  draftTransition,
  editorMutationTransition,
  exportTransition,
  fileImportTransition,
  initialCuratedAction,
  initialDraftPhase,
  initialEditorMutation,
  initialExportState,
  initialFileImport,
  initialInspectorMode,
  initialLibraryLoad,
  initialPackFlow,
  initialPickerState,
  initialPluginLoad,
  initialPromptAction,
  initialPromptSearch,
  inspectorTransition,
  isCuratedBusy,
  isDraftComposerOpen,
  isDraftHandedOff,
  isPackInstallBusy,
  libraryLoadTransition,
  packFlowTransition,
  pickerTransition,
  pluginLoadTransition,
  promptActionTransition,
  promptRowStarred,
  promptSearchTransition,
} from "./ui-fsm.ts";

const curatedEntry = {
  id: "test/skill",
  name: "test-skill",
  publisher: "Test",
  description: "Test skill",
  sourceUrl: "https://example.com/skill",
  license: "MIT",
  useOnce: true,
};

const curatedReview = {
  reviewId: "rev-1",
  digest: "a".repeat(64),
  projectId: "proj-1",
  environmentId: null,
  scope: "project",
  workspacePath: "/work/proj-1",
  useOnceReference: null,
  destination: "available",
  pack: {
    schemaVersion: 1,
    publisher: "Test",
    slug: "test-skill",
    version: "1.0.0",
    title: "test-skill",
    description: "Test skill",
    license: "MIT",
    skills: [],
    prompts: [],
  },
};

const workspaceKeyOne = JSON.stringify({ projectId: "proj-1", environmentId: null });

const workspaceKeyTwo = JSON.stringify({ projectId: "proj-2", environmentId: null });

test("CuratedBrowser FSM gates tickets, clears zombie locks on workspace switch, and clears status on back()", () => {
  let state = initialCuratedAction();
  assert.equal(isCuratedBusy(state), false);

  state = curatedActionTransition(state, {
    type: "start_prepare",
    ticket: 1,
    entryId: curatedEntry.id,
    status: "Preparing test-skill for review…",
  });
  assert.equal(state.kind, "preparing");

  const blockedDoublePrepare = curatedActionTransition(state, {
    type: "start_prepare",
    ticket: 2,
    entryId: "other/skill",
    status: "Preparing other…",
  });

  assert.deepEqual(blockedDoublePrepare, state);

  state = curatedActionTransition(state, { type: "workspace_changed" });
  assert.deepEqual(state, { kind: "browsing", error: "", status: "" });

  const staleResolve = curatedActionTransition(state, {
    type: "prepare_review_succeeded",
    ticket: 1,
    entry: curatedEntry,
    value: curatedReview,
  });

  assert.deepEqual(staleResolve, state);

  state = curatedActionTransition(state, {
    type: "start_prepare",
    ticket: 3,
    entryId: curatedEntry.id,
    status: "Preparing…",
  });
  state = curatedActionTransition(state, {
    type: "prepare_review_succeeded",
    ticket: 3,
    entry: curatedEntry,
    value: curatedReview,
  });
  assert.equal(state.kind, "reviewing");

  const staleWorkspaceConfirm = curatedActionTransition(state, {
    type: "start_confirm",
    ticket: 4,
    workspaceKey: workspaceKeyTwo,
  });

  assert.deepEqual(staleWorkspaceConfirm, state);

  state = curatedActionTransition(state, {
    type: "start_confirm",
    ticket: 4,
    workspaceKey: workspaceKeyOne,
  });
  assert.equal(state.kind, "installing");
  assert.equal(isCuratedBusy(state), true);

  const staleConfirmIgnore = curatedActionTransition(state, {
    type: "confirm_succeeded",
    ticket: 3,
  });

  assert.deepEqual(staleConfirmIgnore, state);

  state = curatedActionTransition(state, {
    type: "confirm_failed",
    ticket: 4,
    error: "Disk full",
  });
  assert.equal(state.kind, "reviewing");
  assert.equal(state.error, "Disk full");
  assert.equal(isCuratedBusy(state), false);

  state = curatedActionTransition(state, { type: "back" });
  assert.deepEqual(state, { kind: "browsing", error: "", status: "" });

  state = curatedActionTransition(state, {
    type: "start_prepare",
    ticket: 5,
    entryId: curatedEntry.id,
    status: "Preparing…",
  });
  state = curatedActionTransition(state, {
    type: "prepare_failed",
    ticket: 5,
    error: "Stale generation",
    staleCatalog: true,
  });
  assert.equal(state.kind, "browsing");
  assert.equal(state.error, "Stale generation");
  assert.match(state.status, /catalog was updated/u);
});

test("PackExplorer FSM enforces ticket and scope gating and preserves previous review across destination changes", () => {
  const source = { kind: "published", slug: "pack", digest: "b".repeat(64) };
  let state = initialPackFlow(source);
  assert.equal(state.kind, "awaiting_workspace");
  assert.equal(isPackInstallBusy(state), false);

  state = packFlowTransition(state, {
    type: "start_review",
    ticket: 1,
    projectId: "proj-1",
    environmentId: null,
    scope: "project",
    canReview: false,
  });
  assert.equal(state.kind, "awaiting_workspace");

  state = packFlowTransition(state, {
    type: "start_review",
    ticket: 1,
    projectId: "proj-1",
    environmentId: null,
    scope: "project",
    canReview: true,
  });
  assert.equal(state.kind, "reviewing");

  state = packFlowTransition(state, {
    type: "review_failed",
    ticket: 99,
    error: "Stale error",
  });
  assert.equal(state.kind, "reviewing");
  assert.equal(packFlowTransition(state, { type: "cancel", source }).kind, "awaiting_workspace");

  state = packFlowTransition(state, {
    type: "review_succeeded",
    ticket: 1,
    review: curatedReview,
  });
  assert.equal(state.kind, "reviewed");

  const wrongWorkspaceInstall = packFlowTransition(state, {
    type: "start_install",
    ticket: 2,
    projectId: "proj-2",
    environmentId: null,
    scope: "project",
  });

  assert.equal(wrongWorkspaceInstall.kind, "reviewed");

  const wrongScopeInstall = packFlowTransition(state, {
    type: "start_install",
    ticket: 2,
    projectId: "proj-1",
    environmentId: null,
    scope: "global",
  });

  assert.equal(wrongScopeInstall.kind, "reviewed");

  const preserved = packFlowTransition(state, {
    type: "context_changed",
    source,
    preserveReview: true,
  });

  assert.equal(preserved.kind, "awaiting_workspace");
  assert.equal(preserved.previousReview?.reviewId, "rev-1");

  state = packFlowTransition(state, {
    type: "start_install",
    ticket: 2,
    projectId: "proj-1",
    environmentId: null,
    scope: "project",
  });
  assert.equal(state.kind, "installing");
  assert.equal(isPackInstallBusy(state), true);

  assert.equal(packFlowTransition(state, { type: "cancel", source }).kind, "installing");

  state = packFlowTransition(state, { type: "context_changed", source });
  assert.equal(state.kind, "awaiting_workspace");
  assert.equal(state.previousReview, null);
  assert.equal(isPackInstallBusy(state), false);

  const staleInstall = packFlowTransition(state, {
    type: "install_succeeded",
    ticket: 2,
    receipt: { ...curatedReview, receipt: "rcpt-1", collectionId: "col-1" },
  });

  assert.equal(staleInstall.kind, "awaiting_workspace");
});

test("PackExportForm FSM blocks double-submit and rejects stale requests", () => {
  let state = initialExportState();
  state = exportTransition(state, { type: "start", requestId: 1 });
  assert.equal(state.kind, "exporting");

  const doubleSubmit = exportTransition(state, { type: "start", requestId: 2 });
  assert.deepEqual(doubleSubmit, state);

  const staleResult = exportTransition(state, {
    type: "succeeded",
    requestId: 99,
    url: "blob:stale",
    digest: "c".repeat(64),
    pack: curatedReview.pack,
  });

  assert.deepEqual(staleResult, state);

  state = exportTransition(state, {
    type: "succeeded",
    requestId: 1,
    url: "blob:valid-1",
    digest: "c".repeat(64),
    pack: curatedReview.pack,
  });
  assert.equal(state.kind, "ready");
  assert.equal(state.url, "blob:valid-1");
});

test("SkillInspector FSM forbids simultaneous edit and delete and clears stale deleteError", () => {
  let mode = initialInspectorMode();
  assert.equal(mode.kind, "viewing");

  mode = inspectorTransition(mode, {
    type: "enter_edit",
    prefix: "---\nname: x\n---\n",
    value: "Body",
    revision: "rev-1",
  });
  assert.equal(mode.kind, "editing");

  const deleteWhileEditing = inspectorTransition(mode, { type: "prompt_delete" });
  assert.deepEqual(deleteWhileEditing, mode);

  mode = inspectorTransition(mode, { type: "start_save" });
  assert.equal(mode.kind, "saving");

  mode = inspectorTransition(mode, { type: "save_succeeded" });
  assert.equal(mode.kind, "viewing");
  assert.equal(mode.status, "Instructions saved.");

  mode = inspectorTransition(mode, { type: "prompt_delete" });
  assert.equal(mode.kind, "confirm_delete");
  mode = inspectorTransition(mode, { type: "start_delete" });
  assert.equal(mode.kind, "deleting");
  mode = inspectorTransition(mode, { type: "delete_failed", error: "Permission denied" });
  assert.equal(mode.kind, "confirm_delete");
  assert.equal(mode.error, "Permission denied");

  mode = inspectorTransition(mode, { type: "cancel_delete" });
  assert.equal(mode.kind, "viewing");
  mode = inspectorTransition(mode, { type: "prompt_delete" });
  assert.equal(mode.kind, "confirm_delete");
  assert.equal(mode.error, "");
});

test("LibraryPage FSMs block dismissal while submitting, clear errors on navigation, and gate FileImport", () => {
  let load = initialLibraryLoad();
  load = libraryLoadTransition(load, {
    type: "load_failed",
    error: "Offline",
  });
  assert.equal(load.kind, "error");
  assert.equal(load.library, null);

  let editor = initialEditorMutation();
  editor = editorMutationTransition(editor, {
    type: "open_form",
    form: { kind: "rename" },
  });
  assert.equal(editor.kind, "editing");

  editor = editorMutationTransition(editor, { type: "start_submit", requestId: 1 });
  assert.equal(editor.kind, "submitting");

  assert.deepEqual(editorMutationTransition(editor, { type: "dismiss_form" }), editor);

  editor = editorMutationTransition(editor, {
    type: "submit_failed",
    requestId: 1,
    error: "Conflict",
  });
  assert.equal(editor.kind, "editing");
  assert.equal(editor.error, "Conflict");

  editor = editorMutationTransition(editor, { type: "dismiss_form" });
  assert.deepEqual(editor, { kind: "idle", error: "" });

  let fileImport = initialFileImport();
  fileImport = fileImportTransition(fileImport, { type: "start_read", requestId: 1 });
  fileImport = fileImportTransition(fileImport, { type: "clear" });
  assert.equal(fileImport.kind, "empty");

  const staleFile = fileImportTransition(fileImport, {
    type: "read_succeeded",
    requestId: 1,
    source: { kind: "markdown", filename: "a.md", text: "hi" },
  });

  assert.equal(staleFile.kind, "empty");
});

test("PromptHistoryBrowser FSM clears stale rows on failure and blocks concurrent mutations", () => {
  const row = {
    kind: "starred",
    id: "p-1",
    prompt: { text: "Review PR", mentions: [] },
  };

  let search = initialPromptSearch();
  search = promptSearchTransition(search, { type: "start" });
  search = promptSearchTransition(search, { type: "succeeded", rows: [row] });
  assert.equal(search.kind, "loaded");
  assert.equal(search.rows.length, 1);

  search = promptSearchTransition(search, { type: "debounce" });
  search = promptSearchTransition(search, { type: "failed", error: "Timed out" });
  assert.equal(search.kind, "failed");
  assert.equal("rows" in search, false);

  let action = initialPromptAction();
  action = promptActionTransition(action, {
    type: "start_star",
    rowKey: "starred:p-1",
    starred: false,
  });
  assert.equal(action.kind, "starring");
  assert.equal(promptRowStarred(row, action), false);
  assert.equal(promptRowStarred({ ...row, id: "p-2" }, action), true);

  const doubleUse = promptActionTransition(action, {
    type: "start_use",
    rowKey: "starred:p-1",
  });

  assert.deepEqual(doubleUse, action);

  action = promptActionTransition(action, { type: "failed", error: "RPC failed" });
  assert.equal(action.kind, "idle");
  assert.equal(action.error, "RPC failed");
  assert.equal(promptRowStarred(row, action), true);
});

test("a confirmed prompt star survives the background reload and unstar removes the saved row", () => {
  const row = { kind: "saved", id: "one", starredId: null };

  const action = promptActionTransition(initialPromptAction(), {
    type: "start_star",
    rowKey: "saved:one",
    starred: true,
  });

  assert.equal(promptRowStarred(row, action), true);

  let state = promptSearchTransition(initialPromptSearch(), {
    type: "succeeded",
    rows: [row, { kind: "starred", id: "other" }],
  });

  state = promptSearchTransition(state, { type: "star_saved", rowKey: "saved:one", id: "new" });
  state = promptSearchTransition(state, { type: "debounce" });
  assert.equal(state.rows[0].starredId, "new");
  state = promptSearchTransition(state, { type: "star_saved", rowKey: "starred:other", id: null });
  assert.deepEqual(state.rows, [{ ...row, starredId: "new" }]);
});

test("SkillDraft FSM prevents open && !handedOff, blocks double-submit, and derives flags", () => {
  let phase = initialDraftPhase();
  assert.equal(phase.kind, "preview");
  assert.equal(isDraftComposerOpen(phase), false);
  assert.equal(isDraftHandedOff(phase), false);
  assert.equal(draftFocusRequest(phase), 0);

  phase = draftTransition(phase, { type: "open_composer" });
  assert.equal(phase.kind, "composer_open");
  assert.equal(isDraftComposerOpen(phase), true);
  assert.equal(isDraftHandedOff(phase), true);
  assert.equal(draftFocusRequest(phase), 1);

  phase = draftTransition(phase, { type: "hide_composer" });
  assert.equal(phase.kind, "composer_hidden");
  assert.equal(isDraftComposerOpen(phase), false);
  assert.equal(isDraftHandedOff(phase), true);

  phase = draftTransition(phase, { type: "open_composer" });
  assert.equal(draftFocusRequest(phase), 2);

  phase = draftTransition(phase, { type: "start_submit" });
  assert.equal(phase.kind, "submitting");
  assert.equal(isDraftComposerOpen(phase), true);
  assert.equal(draftError(phase), "");

  assert.deepEqual(draftTransition(phase, { type: "hide_composer" }), phase);
  assert.deepEqual(draftTransition(phase, { type: "start_submit" }), phase);

  phase = draftTransition(phase, { type: "submit_failed", error: "Spawn failed" });
  assert.equal(phase.kind, "composer_open");
  assert.equal(draftError(phase), "Spawn failed");

  phase = draftTransition(phase, { type: "start_submit" });
  phase = draftTransition(phase, { type: "submit_succeeded" });
  assert.equal(phase.kind, "preview");
  assert.equal(isDraftHandedOff(phase), false);
});

test("CuratedPicker and MarketplacePage FSMs preserve atomic loading and independent plugin load", () => {
  let picker = initialPickerState();
  assert.equal(picker.kind, "loading");

  picker = pickerTransition(picker, {
    type: "load_succeeded",
    context: {
      workspace: { projectId: "proj-1", environmentId: null },
      providerId: "codex",
      canInstall: true,
    },
    sources: [
      {
        id: "skill-1",
        name: "skill-1",
        description: null,
        provider: null,
        scope: "omnyo-project",
        pluginId: null,
        filePath: "/work/.omnyo/skills/skill-1/SKILL.md",
        manageable: true,
        registrySkillId: null,
      },
    ],
  });
  assert.equal(picker.kind, "ready");
  assert.equal(picker.sources.length, 1);

  picker = pickerTransition(picker, { type: "action_failed", error: "Ambiguous skill" });
  assert.equal(picker.kind, "ready");
  assert.equal(picker.actionError, "Ambiguous skill");
  assert.equal(picker.sources.length, 1);

  picker = pickerTransition(picker, { type: "clear_action_error" });
  assert.equal(picker.kind, "ready");
  assert.equal(picker.actionError, "");

  picker = pickerTransition(picker, { type: "load_start" });
  assert.equal(picker.kind, "loading");

  picker = pickerTransition(picker, { type: "load_failed", error: "Network error" });
  assert.equal(picker.kind, "failed");
  assert.equal(picker.error, "Network error");

  let plugin = initialPluginLoad();
  plugin = pluginLoadTransition(plugin, { type: "start" });
  assert.equal(plugin.kind, "loading");
  plugin = pluginLoadTransition(plugin, { type: "failed" });
  assert.equal(plugin.kind, "error");
  plugin = pluginLoadTransition(plugin, {
    type: "succeeded",
    plugins: [{ id: "sentry", enabled: true, hasSettings: true }],
  });
  assert.equal(plugin.kind, "ready");
  assert.equal(plugin.plugins.length, 1);
  plugin = pluginLoadTransition(plugin, { type: "skip" });
  assert.equal(plugin.kind, "idle");
});

test("LibraryLoadState preserves prior library on refresh error and EditorMutationState clears inline errors", () => {
  const sampleLibrary = { revision: 3, collections: [], links: [], prompts: [] };
  let load = initialLibraryLoad();
  load = libraryLoadTransition(load, { type: "load_succeeded", library: sampleLibrary });
  assert.equal(load.kind, "loaded");

  load = libraryLoadTransition(load, { type: "start_load" });
  assert.equal(load.kind, "loading");
  assert.deepEqual(load.library, sampleLibrary);

  load = libraryLoadTransition(load, { type: "load_failed", error: "Refresh failed" });
  assert.equal(load.kind, "error");
  assert.deepEqual(load.library, sampleLibrary);

  const nextLibrary = { ...sampleLibrary, revision: 4 };
  load = libraryLoadTransition(load, { type: "mutation_saved", library: nextLibrary });
  assert.equal(load.kind, "loaded");
  assert.equal(load.library.revision, 4);

  let editor = initialEditorMutation();
  editor = editorMutationTransition(editor, { type: "start_submit", requestId: 1 });
  editor = editorMutationTransition(editor, {
    type: "submit_failed",
    requestId: 1,
    error: "Undo failed",
  });
  assert.equal(editor.kind, "idle");
  assert.equal(editor.error, "Undo failed");

  editor = editorMutationTransition(editor, { type: "dismiss_form" });
  assert.deepEqual(editor, { kind: "idle", error: "" });
});

test("SkillInspector and CuratedBrowser preserve edit state on save failure and confirm_succeeded status", () => {
  let mode = initialInspectorMode();
  mode = inspectorTransition(mode, {
    type: "enter_edit",
    prefix: "",
    value: "Initial",
    revision: "r1",
  });
  mode = inspectorTransition(mode, { type: "edit_value", value: "Updated body" });
  mode = inspectorTransition(mode, { type: "start_save" });
  mode = inspectorTransition(mode, { type: "save_failed", error: "Revision mismatch" });
  assert.equal(mode.kind, "editing");
  assert.equal(mode.value, "Updated body");
  assert.equal(mode.error, "Revision mismatch");

  mode = inspectorTransition(mode, { type: "cancel_edit" });
  assert.deepEqual(mode, { kind: "viewing", status: "" });

  let curated = initialCuratedAction();
  curated = curatedActionTransition(curated, {
    type: "start_prepare",
    ticket: 1,
    entryId: curatedEntry.id,
    status: "Preparing…",
  });
  curated = curatedActionTransition(curated, {
    type: "prepare_review_succeeded",
    ticket: 1,
    entry: curatedEntry,
    value: curatedReview,
  });
  curated = curatedActionTransition(curated, {
    type: "start_confirm",
    ticket: 2,
    workspaceKey: workspaceKeyOne,
  });
  curated = curatedActionTransition(curated, { type: "confirm_succeeded", ticket: 2 });
  assert.deepEqual(curated, {
    kind: "browsing",
    error: "",
    status: `Installed ${curatedEntry.name}.`,
  });

  curated = curatedActionTransition(curated, { type: "query_changed" });
  assert.deepEqual(curated, { kind: "browsing", error: "", status: "" });
});
