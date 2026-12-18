import type { z } from "zod";
import type { CuratedEntry, curatedRpc } from "./curated-contract.ts";
import type { Library, Workspace } from "./library-contract.ts";
import type { InstalledSource } from "./library-view.ts";
import type {
  PackDestinationScope,
  packConfirmResult,
  packReviewInput,
  packReviewResult,
  SkillPack,
} from "./pack.ts";
import type { PromptRow } from "./prompt-contract.ts";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type CuratedCatalog = z.infer<(typeof curatedRpc)["catalogGet"]["output"]>;

export type CuratedReview = z.infer<(typeof curatedRpc)["catalogReview"]["output"]>;

export type CatalogState =
  | { kind: "loading" }
  | { kind: "ready"; catalog: CuratedCatalog }
  | { kind: "failed"; error: string };

export type CuratedActionState =
  | { kind: "browsing"; error: string; status: string }
  | { kind: "preparing"; ticket: number; entryId: string; status: string }
  | { kind: "reviewing"; entry: CuratedEntry; value: CuratedReview; error: string }
  | { kind: "installing"; ticket: number; entry: CuratedEntry; value: CuratedReview };

export type CuratedActionEvent =
  | { type: "workspace_changed" }
  | { type: "query_changed" }
  | { type: "status_announced"; status: string }
  | { type: "back" }
  | { type: "start_prepare"; ticket: number; entryId: string; status: string }
  | { type: "prepare_use_once_succeeded"; ticket: number }
  | { type: "prepare_review_succeeded"; ticket: number; entry: CuratedEntry; value: CuratedReview }
  | { type: "prepare_failed"; ticket: number; error: string; staleCatalog: boolean }
  | { type: "start_confirm"; ticket: number; workspaceKey: string }
  | { type: "confirm_succeeded"; ticket: number }
  | { type: "confirm_failed"; ticket: number; error: string };

export function initialCuratedAction(): CuratedActionState {
  return { kind: "browsing", error: "", status: "" };
}

export function curatedWorkspaceMatches(review: CuratedReview, workspaceKey: string): boolean {
  return (
    JSON.stringify({
      projectId: review.projectId,
      environmentId: review.environmentId,
    }) === workspaceKey
  );
}

export function isCuratedBusy(state: CuratedActionState): boolean {
  return state.kind === "installing";
}

export function isCuratedPending(state: CuratedActionState): boolean {
  return state.kind === "preparing" || state.kind === "installing";
}

export function curatedActionTransition(
  state: CuratedActionState,
  event: CuratedActionEvent,
): CuratedActionState {
  switch (event.type) {
    case "workspace_changed":
      return { kind: "browsing", error: "", status: "" };
    case "query_changed":
      if (state.kind !== "browsing") return state;

      return { ...state, status: "" };
    case "status_announced":
      if (state.kind !== "browsing") return state;

      return { ...state, status: event.status };
    case "back":
      if (state.kind !== "reviewing") return state;

      return { kind: "browsing", error: "", status: "" };
    case "start_prepare":
      if (state.kind !== "browsing") return state;

      return {
        kind: "preparing",
        ticket: event.ticket,
        entryId: event.entryId,
        status: event.status,
      };
    case "prepare_use_once_succeeded":
      if (state.kind !== "preparing" || state.ticket !== event.ticket) return state;

      return { kind: "browsing", error: "", status: "" };
    case "prepare_review_succeeded":
      if (state.kind !== "preparing" || state.ticket !== event.ticket) return state;

      return { kind: "reviewing", entry: event.entry, value: event.value, error: "" };
    case "prepare_failed":
      if (state.kind !== "preparing" || state.ticket !== event.ticket) return state;

      return {
        kind: "browsing",
        error: event.error,
        status: event.staleCatalog
          ? "The catalog was updated. Review the results and choose the skill again."
          : "",
      };
    case "start_confirm":
      if (state.kind !== "reviewing" || !curatedWorkspaceMatches(state.value, event.workspaceKey))
        return state;

      return {
        kind: "installing",
        ticket: event.ticket,
        entry: state.entry,
        value: state.value,
      };
    case "confirm_succeeded":
      if (state.kind !== "installing" || state.ticket !== event.ticket) return state;

      return {
        kind: "browsing",
        error: "",
        status: `Installed ${state.entry.name}.`,
      };
    case "confirm_failed":
      if (state.kind !== "installing" || state.ticket !== event.ticket) return state;

      return {
        kind: "reviewing",
        entry: state.entry,
        value: state.value,
        error: event.error,
      };
    default:
      return assertNever(event);
  }
}

export type PackSource = z.infer<typeof packReviewInput>["source"];

export type PackReview = z.infer<typeof packReviewResult>;

export type PackReceipt = z.infer<typeof packConfirmResult>;

export type PackFlowState =
  | { kind: "empty" }
  | { kind: "awaiting_workspace"; source: PackSource; previousReview: PackReview | null }
  | {
      kind: "reviewing";
      ticket: number;
      source: PackSource;
      projectId: string;
      environmentId: string | null;
      scope: PackDestinationScope;
      previousReview: PackReview | null;
    }
  | {
      kind: "review_failed";
      source: PackSource;
      error: string;
      previousReview: PackReview | null;
    }
  | { kind: "reviewed"; source: PackSource; review: PackReview; error: string }
  | { kind: "installing"; ticket: number; source: PackSource; review: PackReview }
  | { kind: "installed"; source: PackSource; receipt: PackReceipt };

export type PackFlowEvent =
  | { type: "context_changed"; source: PackSource | null; preserveReview?: boolean }
  | {
      type: "start_review";
      ticket: number;
      projectId: string;
      environmentId: string | null;
      scope: PackDestinationScope;
      canReview: boolean;
    }
  | { type: "review_succeeded"; ticket: number; review: PackReview }
  | { type: "review_failed"; ticket: number; error: string }
  | {
      type: "start_install";
      ticket: number;
      projectId: string;
      environmentId: string | null;
      scope: PackDestinationScope;
    }
  | { type: "install_succeeded"; ticket: number; receipt: PackReceipt }
  | { type: "install_failed"; ticket: number; error: string }
  | { type: "cancel"; source: PackSource | null };

export function initialPackFlow(source: PackSource | null): PackFlowState {
  return source === null
    ? { kind: "empty" }
    : { kind: "awaiting_workspace", source, previousReview: null };
}

export function isPackInstallBusy(state: PackFlowState): boolean {
  return state.kind === "installing";
}

function carryPackReview(state: PackFlowState): PackReview | null {
  if (state.kind === "reviewed" || state.kind === "installing") return state.review;

  if (
    state.kind === "awaiting_workspace" ||
    state.kind === "reviewing" ||
    state.kind === "review_failed"
  ) {
    return state.previousReview;
  }

  return null;
}

export function packFlowTransition(state: PackFlowState, event: PackFlowEvent): PackFlowState {
  switch (event.type) {
    case "context_changed":
      if (event.source === null) return { kind: "empty" };

      return {
        kind: "awaiting_workspace",
        source: event.source,
        previousReview: event.preserveReview ? carryPackReview(state) : null,
      };
    case "start_review":
      if (
        (state.kind !== "awaiting_workspace" && state.kind !== "review_failed") ||
        !event.canReview
      )
        return state;

      return {
        kind: "reviewing",
        ticket: event.ticket,
        source: state.source,
        projectId: event.projectId,
        environmentId: event.environmentId,
        scope: event.scope,
        previousReview: state.previousReview,
      };
    case "review_succeeded":
      if (state.kind !== "reviewing" || state.ticket !== event.ticket) return state;

      return { kind: "reviewed", source: state.source, review: event.review, error: "" };
    case "review_failed":
      if (state.kind !== "reviewing" || state.ticket !== event.ticket) return state;

      return {
        kind: "review_failed",
        source: state.source,
        error: event.error,
        previousReview: state.previousReview,
      };
    case "start_install":
      if (
        state.kind !== "reviewed" ||
        state.review.projectId !== event.projectId ||
        state.review.environmentId !== event.environmentId ||
        state.review.scope !== event.scope
      )
        return state;

      return {
        kind: "installing",
        ticket: event.ticket,
        source: state.source,
        review: state.review,
      };
    case "install_succeeded":
      if (state.kind !== "installing" || state.ticket !== event.ticket) return state;

      return { kind: "installed", source: state.source, receipt: event.receipt };
    case "install_failed":
      if (state.kind !== "installing" || state.ticket !== event.ticket) return state;

      return {
        kind: "reviewed",
        source: state.source,
        review: state.review,
        error: event.error,
      };
    case "cancel":
      if (state.kind === "installing") return state;

      return initialPackFlow(event.source);
    default:
      return assertNever(event);
  }
}

export type ExportState =
  | { kind: "idle" }
  | { kind: "exporting"; requestId: number }
  | { kind: "ready"; url: string; digest: string; pack: SkillPack }
  | { kind: "failed"; error: string };

export type ExportEvent =
  | { type: "start"; requestId: number }
  | { type: "succeeded"; requestId: number; url: string; digest: string; pack: SkillPack }
  | { type: "failed"; requestId: number; error: string };

export function initialExportState(): ExportState {
  return { kind: "idle" };
}

export function exportTransition(state: ExportState, event: ExportEvent): ExportState {
  switch (event.type) {
    case "start":
      if (state.kind === "exporting") return state;

      return { kind: "exporting", requestId: event.requestId };
    case "succeeded":
      if (state.kind !== "exporting" || state.requestId !== event.requestId) return state;

      return { kind: "ready", url: event.url, digest: event.digest, pack: event.pack };
    case "failed":
      if (state.kind !== "exporting" || state.requestId !== event.requestId) return state;

      return { kind: "failed", error: event.error };
    default:
      return assertNever(event);
  }
}

export type InspectorMode =
  | { kind: "viewing"; status: string }
  | { kind: "editing"; prefix: string; value: string; revision: string; error: string }
  | { kind: "saving"; prefix: string; value: string; revision: string }
  | { kind: "confirm_delete"; error: string }
  | { kind: "deleting" };

export type InspectorEvent =
  | { type: "enter_edit"; prefix: string; value: string; revision: string }
  | { type: "edit_value"; value: string }
  | { type: "cancel_edit" }
  | { type: "start_save" }
  | { type: "save_succeeded" }
  | { type: "save_failed"; error: string }
  | { type: "prompt_delete" }
  | { type: "cancel_delete" }
  | { type: "start_delete" }
  | { type: "delete_failed"; error: string };

export function initialInspectorMode(): InspectorMode {
  return { kind: "viewing", status: "" };
}

export function inspectorTransition(state: InspectorMode, event: InspectorEvent): InspectorMode {
  switch (event.type) {
    case "enter_edit":
      if (state.kind !== "viewing") return state;

      return {
        kind: "editing",
        prefix: event.prefix,
        value: event.value,
        revision: event.revision,
        error: "",
      };
    case "edit_value":
      if (state.kind !== "editing") return state;

      return { ...state, value: event.value };
    case "cancel_edit":
      if (state.kind !== "editing") return state;

      return { kind: "viewing", status: "" };
    case "start_save":
      if (state.kind !== "editing" || state.value.trim() === "") return state;

      return {
        kind: "saving",
        prefix: state.prefix,
        value: state.value,
        revision: state.revision,
      };
    case "save_succeeded":
      if (state.kind !== "saving") return state;

      return { kind: "viewing", status: "Instructions saved." };
    case "save_failed":
      if (state.kind !== "saving") return state;

      return {
        kind: "editing",
        prefix: state.prefix,
        value: state.value,
        revision: state.revision,
        error: event.error,
      };
    case "prompt_delete":
      if (state.kind !== "viewing") return state;

      return { kind: "confirm_delete", error: "" };
    case "cancel_delete":
      if (state.kind !== "confirm_delete") return state;

      return { kind: "viewing", status: "" };
    case "start_delete":
      if (state.kind !== "confirm_delete") return state;

      return { kind: "deleting" };
    case "delete_failed":
      if (state.kind !== "deleting") return state;

      return { kind: "confirm_delete", error: event.error };
    default:
      return assertNever(event);
  }
}

export type LibraryLoadState =
  | { kind: "loading"; library: Library | null }
  | { kind: "loaded"; library: Library }
  | { kind: "error"; library: Library | null; error: string };

export type LibraryLoadEvent =
  | { type: "start_load" }
  | { type: "load_succeeded"; library: Library }
  | { type: "load_failed"; error: string }
  | { type: "mutation_saved"; library: Library };

export function initialLibraryLoad(): LibraryLoadState {
  return { kind: "loading", library: null };
}

export function libraryLoadTransition(
  state: LibraryLoadState,
  event: LibraryLoadEvent,
): LibraryLoadState {
  switch (event.type) {
    case "start_load":
      return { kind: "loading", library: state.library };
    case "load_succeeded":
      return { kind: "loaded", library: event.library };
    case "load_failed":
      return { kind: "error", library: state.library, error: event.error };
    case "mutation_saved":
      return { kind: "loaded", library: event.library };
    default:
      return assertNever(event);
  }
}

export type EditorMutationState<TForm> =
  | { kind: "idle"; error: string }
  | { kind: "editing"; form: TForm; error: string }
  | { kind: "submitting"; form: TForm | null; requestId: number };

export type EditorMutationEvent<TForm> =
  | { type: "open_form"; form: TForm }
  | { type: "dismiss_form" }
  | { type: "clear_error" }
  | { type: "start_submit"; requestId: number }
  | { type: "submit_validation_failed"; error: string }
  | { type: "submit_succeeded"; requestId: number }
  | { type: "submit_failed"; requestId: number; error: string };

export function initialEditorMutation<TForm>(): EditorMutationState<TForm> {
  return { kind: "idle", error: "" };
}

export function editorMutationTransition<TForm>(
  state: EditorMutationState<TForm>,
  event: EditorMutationEvent<TForm>,
): EditorMutationState<TForm> {
  switch (event.type) {
    case "open_form":
      if (state.kind === "submitting") return state;

      return { kind: "editing", form: event.form, error: "" };
    case "dismiss_form":
      if (state.kind === "submitting") return state;

      return { kind: "idle", error: "" };
    case "clear_error":
      if (state.kind === "submitting") return state;

      if (state.kind === "editing") return { ...state, error: "" };

      return { kind: "idle", error: "" };
    case "start_submit":
      if (state.kind === "submitting") return state;

      return {
        kind: "submitting",
        form: state.kind === "editing" ? state.form : null,
        requestId: event.requestId,
      };
    case "submit_validation_failed":
      if (state.kind === "submitting") return state;

      if (state.kind === "editing") return { ...state, error: event.error };

      return { kind: "idle", error: event.error };
    case "submit_succeeded":
      if (state.kind !== "submitting" || state.requestId !== event.requestId) return state;

      return { kind: "idle", error: "" };
    case "submit_failed":
      if (state.kind !== "submitting" || state.requestId !== event.requestId) return state;

      if (state.form !== null) return { kind: "editing", form: state.form, error: event.error };

      return { kind: "idle", error: event.error };
    default:
      return assertNever(event);
  }
}

export type FileImportState<TSource> =
  | { kind: "empty" }
  | { kind: "reading"; requestId: number }
  | { kind: "ready"; source: TSource }
  | { kind: "error"; error: string };

export type FileImportEvent<TSource> =
  | { type: "start_read"; requestId: number }
  | { type: "read_succeeded"; requestId: number; source: TSource }
  | { type: "read_failed"; requestId: number; error: string }
  | { type: "set_source"; source: TSource }
  | { type: "clear" };

export function initialFileImport<TSource>(): FileImportState<TSource> {
  return { kind: "empty" };
}

export function fileImportTransition<TSource>(
  state: FileImportState<TSource>,
  event: FileImportEvent<TSource>,
): FileImportState<TSource> {
  switch (event.type) {
    case "start_read":
      return { kind: "reading", requestId: event.requestId };
    case "read_succeeded":
      if (state.kind !== "reading" || state.requestId !== event.requestId) return state;

      return { kind: "ready", source: event.source };
    case "read_failed":
      if (state.kind !== "reading" || state.requestId !== event.requestId) return state;

      return { kind: "error", error: event.error };
    case "set_source":
      return { kind: "ready", source: event.source };
    case "clear":
      return { kind: "empty" };
    default:
      return assertNever(event);
  }
}

export type ReferenceLoadState =
  | { kind: "loading" }
  | { kind: "loaded"; content: string }
  | { kind: "error"; error: string };

export type PromptSearchState =
  | { kind: "debouncing"; rows: PromptRow[] }
  | { kind: "loading"; rows: PromptRow[] }
  | { kind: "loaded"; rows: PromptRow[] }
  | { kind: "failed"; error: string };

export type PromptSearchEvent =
  | { type: "debounce" }
  | { type: "start" }
  | { type: "succeeded"; rows: PromptRow[] }
  | { type: "star_saved"; rowKey: string; id: string | null }
  | { type: "failed"; error: string };

export function initialPromptSearch(): PromptSearchState {
  return { kind: "debouncing", rows: [] };
}

export function promptSearchTransition(
  state: PromptSearchState,
  event: PromptSearchEvent,
): PromptSearchState {
  switch (event.type) {
    case "debounce":
      return { kind: "debouncing", rows: state.kind === "failed" ? [] : state.rows };
    case "start":
      return { kind: "loading", rows: state.kind === "failed" ? [] : state.rows };
    case "succeeded":
      return { kind: "loaded", rows: event.rows };
    case "star_saved": {
      if (state.kind === "failed") return state;

      const rows = state.rows.flatMap((row): PromptRow[] => {
        if (promptRowKey(row) !== event.rowKey) return [row];

        if (row.kind === "starred") return event.id === null ? [] : [row];

        return [{ ...row, starredId: event.id }];
      });

      return { ...state, rows };
    }

    case "failed":
      return { kind: "failed", error: event.error };
    default:
      return assertNever(event);
  }
}

export type PromptActionState =
  | { kind: "idle"; error: string }
  | { kind: "starring"; rowKey: string; starred: boolean }
  | { kind: "using"; rowKey: string };

export function promptRowKey(row: PromptRow) {
  return `${row.kind}:${row.id}`;
}

export function promptRowStarred(row: PromptRow, action: PromptActionState) {
  return action.kind === "starring" && action.rowKey === promptRowKey(row)
    ? action.starred
    : row.kind === "starred" || row.starredId !== null;
}

export type PromptActionEvent =
  | { type: "start_star"; rowKey: string; starred: boolean }
  | { type: "start_use"; rowKey: string }
  | { type: "settled" }
  | { type: "failed"; error: string }
  | { type: "clear_error" };

export function initialPromptAction(): PromptActionState {
  return { kind: "idle", error: "" };
}

export function promptActionTransition(
  state: PromptActionState,
  event: PromptActionEvent,
): PromptActionState {
  switch (event.type) {
    case "start_star":
      if (state.kind !== "idle") return state;

      return { kind: "starring", rowKey: event.rowKey, starred: event.starred };
    case "start_use":
      if (state.kind !== "idle") return state;

      return { kind: "using", rowKey: event.rowKey };
    case "settled":
      if (state.kind === "idle") return state;

      return { kind: "idle", error: "" };
    case "failed":
      if (state.kind === "idle") return state;

      return { kind: "idle", error: event.error };
    case "clear_error":
      if (state.kind !== "idle") return state;

      return { kind: "idle", error: "" };
    default:
      return assertNever(event);
  }
}

export type DraftPhase =
  | { kind: "preview"; error: string }
  | { kind: "composer_open"; focus: number; error: string }
  | { kind: "submitting"; focus: number }
  | { kind: "composer_hidden"; focus: number; error: string };

export type DraftEvent =
  | { type: "open_composer" }
  | { type: "hide_composer" }
  | { type: "start_submit" }
  | { type: "submit_succeeded" }
  | { type: "submit_failed"; error: string };

export function initialDraftPhase(): DraftPhase {
  return { kind: "preview", error: "" };
}

export function isDraftComposerOpen(phase: DraftPhase): boolean {
  return phase.kind === "composer_open" || phase.kind === "submitting";
}

export function isDraftHandedOff(phase: DraftPhase): boolean {
  return phase.kind !== "preview";
}

export function draftFocusRequest(phase: DraftPhase): number {
  return phase.kind === "preview" ? 0 : phase.focus;
}

export function draftError(phase: DraftPhase): string {
  return phase.kind === "submitting" ? "" : phase.error;
}

export function draftTransition(state: DraftPhase, event: DraftEvent): DraftPhase {
  switch (event.type) {
    case "open_composer":
      if (state.kind !== "preview" && state.kind !== "composer_hidden") return state;

      return {
        kind: "composer_open",
        focus: (state.kind === "preview" ? 0 : state.focus) + 1,
        error: "",
      };
    case "hide_composer":
      if (state.kind !== "composer_open") return state;

      return { kind: "composer_hidden", focus: state.focus, error: "" };
    case "start_submit":
      if (state.kind !== "composer_open") return state;

      return { kind: "submitting", focus: state.focus };
    case "submit_succeeded":
      if (state.kind !== "submitting") return state;

      return { kind: "preview", error: "" };
    case "submit_failed":
      if (state.kind !== "submitting") return state;

      return { kind: "composer_open", focus: state.focus, error: event.error };
    default:
      return assertNever(event);
  }
}

export type PickerContext = {
  workspace: Workspace;
  providerId: string;
  canInstall: boolean;
};

export type PickerState =
  | { kind: "loading" }
  | {
      kind: "ready";
      context: PickerContext | null;
      sources: InstalledSource[];
      actionError: string;
    }
  | { kind: "failed"; error: string };

export type PickerEvent =
  | { type: "load_start" }
  | { type: "load_succeeded"; context: PickerContext | null; sources: InstalledSource[] }
  | { type: "load_failed"; error: string }
  | { type: "sources_updated"; sources: InstalledSource[] }
  | { type: "action_failed"; error: string }
  | { type: "clear_action_error" };

export function initialPickerState(): PickerState {
  return { kind: "loading" };
}

export function pickerTransition(state: PickerState, event: PickerEvent): PickerState {
  switch (event.type) {
    case "load_start":
      return { kind: "loading" };
    case "load_succeeded":
      return {
        kind: "ready",
        context: event.context,
        sources: event.sources,
        actionError: "",
      };
    case "load_failed":
      return { kind: "failed", error: event.error };
    case "sources_updated":
      if (state.kind !== "ready") return state;

      return { ...state, sources: event.sources, actionError: "" };
    case "action_failed":
      if (state.kind !== "ready") return state;

      return { ...state, actionError: event.error };
    case "clear_action_error":
      if (state.kind !== "ready") return state;

      return { ...state, actionError: "" };
    default:
      return assertNever(event);
  }
}

export type MarketplacePluginState = {
  id: string;
  enabled: boolean;
  hasSettings: boolean;
};

export type PluginLoad =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; plugins: MarketplacePluginState[] }
  | { kind: "error" };

export type PluginLoadEvent =
  | { type: "skip" }
  | { type: "start" }
  | { type: "succeeded"; plugins: MarketplacePluginState[] }
  | { type: "failed" };

export function initialPluginLoad(): PluginLoad {
  return { kind: "idle" };
}

export function pluginLoadTransition(state: PluginLoad, event: PluginLoadEvent): PluginLoad {
  switch (event.type) {
    case "skip":
      return { kind: "idle" };
    case "start":
      return { kind: "loading" };
    case "succeeded":
      return { kind: "ready", plugins: event.plugins };
    case "failed":
      return { kind: "error" };
    default:
      return assertNever(event);
  }
}
