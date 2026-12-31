import type {
  EnvironmentFilePreviewSource,
  ThreadListFilters,
  ThreadSearchFilters,
} from "@omnyo/client-core";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import {
  DEFAULT_FILE_ONLY_PATH_LIST_OPTIONS,
  type PathListOptions,
} from "@/lib/path-list-options";
import {
  DEFAULT_THREAD_STORAGE_FILE_LIST_OPTIONS,
  type ThreadStorageFileListOptions,
} from "@/lib/thread-storage-files";

export const PROJECT_SOURCE_BRANCHES_QUERY_KEY = "projectSourceBranches";

export const SIDEBAR_NAVIGATION_QUERY_KEY = "sidebarNavigation";

export const THREADS_QUERY_KEY = "threads";

export const THREAD_QUERY_KEY = "thread";

export const ENVIRONMENT_WORK_STATUS_QUERY_KEY = "environmentWorkStatus";

export const ENVIRONMENT_MERGE_BASE_BRANCHES_QUERY_KEY =
  "environmentMergeBaseBranches";

export const ENVIRONMENT_DIFF_FILES_QUERY_KEY = "environmentDiffFiles";

export const THREAD_TIMELINE_QUERY_KEY = "threadTimeline";

export const SYSTEM_EXECUTION_OPTIONS_QUERY_KEY = "systemExecutionOptions";

export const CLAUDE_PROFILES_QUERY_KEY = "claudeProfiles";

export const ARCHIVED_THREADS_LIST_KIND = "archivedList";

export const SHELVED_THREADS_LIST_KIND = "shelvedList";

export interface ThreadListQueryFilters {
  projectId?: string;
  hostId?: string;
  hasParent?: ThreadListFilters["hasParent"];
  parentThreadId?: string;
  sourceThreadId?: string;
  originKind?: ThreadListFilters["originKind"];
  archived: boolean;
  limit?: number;
}

interface ThreadSearchQueryFilters {
  query: ThreadSearchFilters["query"];
  limitPerGroup: NonNullable<ThreadSearchFilters["limitPerGroup"]>;
}

export type ArchivedThreadsKindFilter = "all" | "root" | "child";

export interface ArchivedThreadsListFilters {
  projectId?: string;
  kind?: ArchivedThreadsKindFilter;
}

type HostQueryId = string | null | undefined;

export type TerminalQueryScope =
  | { kind: "thread"; threadId: string }
  | { kind: "environment"; environmentId: string }
  | { kind: "host_path"; cwd?: string; hostId: string };

export type EnvironmentWorkStatusQueryKey = readonly [
  typeof ENVIRONMENT_WORK_STATUS_QUERY_KEY,
  string | null | undefined,
  string | null,
];

export interface ThreadTimelineTurnSummaryDetailsQueryIdentity {
  itemId: string | null;
  sourceSeqEnd: number;
  sourceSeqStart: number;
  threadId: string;
  turnId: string;
}

export type ThreadConversationOutlineRole = "user" | "assistant";

interface SystemProvidersQueryKeyArgs {
  capability?: "usage" | null;
  environmentId?: string | null;
  hostId?: string | null;
}

interface SystemExecutionOptionsQueryKeyArgs {
  selectedModel?: string;
  claudeProfileId?: string;
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
}

export function threadContinuationsQueryKey() {
  return ["threadContinuations"] as const;
}

export function threadStartMachinesQueryKey(threadId: string) {
  return ["threadStartMachines", threadId] as const;
}

export function managedPreviewsQueryKey(threadId: string) {
  return ["managed-previews", threadId] as const;
}

export function managedPreviewStatusQueryKey(previewId: string | undefined) {
  return ["managed-preview-status", previewId] as const;
}

export function hostsQueryKey(includeCreating = false) {
  return includeCreating ? (["hosts", true] as const) : (["hosts"] as const);
}

export function machineHealthQueryKey() {
  return ["machineHealth"] as const;
}

export function terminalOutputTailQueryKey(terminalId: string) {
  return ["terminalOutputTail", terminalId] as const;
}

export function hostDiscoveredReposQueryKey(hostId: HostQueryId) {
  return ["hostDiscoveredRepos", hostId] as const;
}

export function hostDirectoryQueryKey(
  hostId: HostQueryId,
  path: string | null,
) {
  return ["hostDirectory", hostId, path] as const;
}

export function checkoutDecisionQueryKey(scope: {
  projectId?: string;
  hostId?: string;
  targetPath?: string;
  provisioningId?: string;
}) {
  return ["checkoutDecision", scope] as const;
}

export function projectPathsQueryKey(
  projectId: string | undefined,
  environmentId: string | null,
  hostId: string | null,
  query: string,
  limit: number,
  includeFiles: boolean,
  includeDirectories: boolean,
) {
  return [
    "projectPaths",
    projectId,
    environmentId,
    hostId,
    query,
    limit,
    includeFiles,
    includeDirectories,
  ] as const;
}

export function projectFilePreviewQueryKey(
  projectId: string | undefined,
  environmentId: string | null,
  hostId: string | null,
  path: string | null,
) {
  return [
    "projectFilePreview",
    projectId,
    environmentId,
    hostId,
    path,
  ] as const;
}

export function projectAttachmentPreviewQueryKey(
  projectId: string,
  path: string,
) {
  return ["projectAttachmentPreview", projectId, path] as const;
}

export function allProjectPathsQueryKeyPrefix() {
  return ["projectPaths"] as const;
}

export function environmentPathsQueryKey(
  environmentId: string | undefined,
  query: string,
  limit: number,
  includeFiles: boolean,
  includeDirectories: boolean,
) {
  return [
    "environmentPaths",
    environmentId,
    query,
    limit,
    includeFiles,
    includeDirectories,
  ] as const;
}

export function environmentPathsQueryKeyPrefix(environmentId: string) {
  return ["environmentPaths", environmentId] as const;
}

export function projectPromptHistoryQueryKey(
  projectId: string | null | undefined,
) {
  return ["projectPromptHistory", projectId] as const;
}

export function projectDefaultExecutionOptionsQueryKey({
  projectId,
}: {
  projectId: string;
}) {
  return ["projectDefaultExecutionOptions", projectId] as const;
}

export function projectPromptHistoryQueryKeyPrefix() {
  return ["projectPromptHistory"] as const;
}

export function projectPathsQueryKeyPrefix(projectId: string) {
  return ["projectPaths", projectId] as const;
}

export function projectSourceBranchesQueryKey(
  projectId: string,
  hostId: string,
  query = "",
  limit = 50,
  selectedBranch = "",
) {
  return [
    PROJECT_SOURCE_BRANCHES_QUERY_KEY,
    projectId,
    hostId,
    query,
    limit,
    selectedBranch,
  ] as const;
}

export function allProjectSourceBranchesQueryKeyPrefix() {
  return [PROJECT_SOURCE_BRANCHES_QUERY_KEY] as const;
}

export function projectSourceBranchesQueryKeyPrefix(projectId: string) {
  return [PROJECT_SOURCE_BRANCHES_QUERY_KEY, projectId] as const;
}

export function sidebarNavigationQueryKey() {
  return [SIDEBAR_NAVIGATION_QUERY_KEY] as const;
}

export function threadsQueryKey() {
  return [THREADS_QUERY_KEY] as const;
}

export function threadListQueryKey(filters: ThreadListQueryFilters) {
  return [THREADS_QUERY_KEY, filters] as const;
}

export function threadSearchQueryKey(filters: ThreadSearchQueryFilters) {
  return ["threadSearch", filters] as const;
}

export function threadSearchQueryKeyPrefix() {
  return ["threadSearch"] as const;
}

export function archivedThreadsListQueryKey(
  filters: ArchivedThreadsListFilters,
) {
  return [THREADS_QUERY_KEY, ARCHIVED_THREADS_LIST_KIND, filters] as const;
}

export function shelvedThreadsListQueryKey() {
  return [
    THREADS_QUERY_KEY,
    SHELVED_THREADS_LIST_KIND,
    {} as Record<string, never>,
  ] as const;
}

export function disabledThreadListQueryKey(filters?: ThreadListQueryFilters) {
  return filters
    ? (["threadsDisabled", filters] as const)
    : (["threadsDisabled"] as const);
}

export function threadQueryKey(threadId: string) {
  return [THREAD_QUERY_KEY, threadId] as const;
}

export function threadTabsQueryKey(threadId: string) {
  return ["threadTabs", threadId] as const;
}

export function threadDetailBootstrapQueryKey(threadId: string) {
  return ["threadDetailBootstrap", threadId] as const;
}

export function threadPluginBootstrapQueryKey(threadId: string) {
  return ["threadPluginBootstrap", threadId] as const;
}

export function allThreadPluginBootstrapQueryKeyPrefix() {
  return ["threadPluginBootstrap"] as const;
}

export function threadOpenRuntimeIdentityQueryKey() {
  return ["threadOpenRuntimeIdentity"] as const;
}

export function allThreadDetailBootstrapQueryKeyPrefix() {
  return ["threadDetailBootstrap"] as const;
}

export function allThreadQueryKeyPrefix() {
  return [THREAD_QUERY_KEY] as const;
}

export function threadDefaultExecutionOptionsQueryKey(threadId: string) {
  return ["threadDefaultExecutionOptions", threadId] as const;
}

export function allThreadDefaultExecutionOptionsQueryKeyPrefix() {
  return ["threadDefaultExecutionOptions"] as const;
}

export function threadQueuedMessagesQueryKey(threadId: string) {
  return ["threadQueuedMessages", threadId] as const;
}

export function allThreadQueuedMessagesQueryKeyPrefix() {
  return ["threadQueuedMessages"] as const;
}

export function threadPromptHistoryQueryKey(threadId: string) {
  return ["threadPromptHistory", threadId] as const;
}

export function threadPromptHistoryQueryKeyPrefix() {
  return ["threadPromptHistory"] as const;
}

export function threadPendingInteractionsQueryKey(threadId: string) {
  return ["threadPendingInteractions", threadId] as const;
}

export function allThreadPendingInteractionsQueryKeyPrefix() {
  return ["threadPendingInteractions"] as const;
}

export function terminalsQueryKey(scope: TerminalQueryScope) {
  return ["terminals", scope] as const;
}

export function allTerminalsQueryKeyPrefix() {
  return ["terminals"] as const;
}

export function projectCommandCatalogQueryKey(
  projectId: string | undefined,
  providerId: string | undefined,
  environmentId: string | null,
  hostId: string | null,
) {
  return [
    "projectCommandCatalog",
    projectId,
    providerId,
    environmentId,
    environmentId === null ? hostId : null,
  ] as const;
}

export function allProjectCommandCatalogQueryKeyPrefix() {
  return ["projectCommandCatalog"] as const;
}

export function threadStorageFilesQueryKey(
  threadId: string,
  options: ThreadStorageFileListOptions = DEFAULT_THREAD_STORAGE_FILE_LIST_OPTIONS,
) {
  return ["threadStorageFiles", threadId, options] as const;
}

export function threadStorageLocationQueryKey(threadId: string) {
  return ["threadStorageLocation", threadId] as const;
}

export function allThreadStorageLocationsQueryKeyPrefix() {
  return ["threadStorageLocation"] as const;
}

export function threadStoragePathsQueryKey(
  threadId: string,
  options: PathListOptions = DEFAULT_FILE_ONLY_PATH_LIST_OPTIONS,
) {
  return ["threadStoragePaths", threadId, options] as const;
}

export function allThreadStorageFilesQueryKeyPrefix() {
  return ["threadStorageFiles"] as const;
}

export function allThreadStoragePathsQueryKeyPrefix() {
  return ["threadStoragePaths"] as const;
}

export function threadStorageFilesForThreadQueryKeyPrefix(threadId: string) {
  return ["threadStorageFiles", threadId] as const;
}

export function threadStoragePathsForThreadQueryKeyPrefix(threadId: string) {
  return ["threadStoragePaths", threadId] as const;
}

export function threadStorageFilePreviewQueryKey(
  threadId: string,
  path: string | null,
) {
  return ["threadStorageFilePreview", threadId, path] as const;
}

export function allThreadStorageFilePreviewQueryKeyPrefix() {
  return ["threadStorageFilePreview"] as const;
}

export function threadStorageFilePreviewQueryKeyPrefix(threadId: string) {
  return ["threadStorageFilePreview", threadId] as const;
}

export function threadHostFilePreviewQueryKey(
  threadId: string,
  environmentId: string | null | undefined,
  path: string | null,
) {
  return ["threadHostFilePreview", threadId, environmentId, path] as const;
}

export function hostFilePreviewQueryKey(
  hostId: string | null,
  path: string | null,
) {
  return ["hostFilePreview", hostId, path] as const;
}

export function allThreadHostFilePreviewQueryKeyPrefix() {
  return ["threadHostFilePreview"] as const;
}

export function allEnvironmentQueryKeyPrefix() {
  return ["environment"] as const;
}

export function environmentQueryKey(environmentId: string | null | undefined) {
  return ["environment", environmentId] as const;
}

export function environmentWorkStatusQueryKey(
  environmentId: string | null | undefined,
  mergeBaseBranch: string | null,
): EnvironmentWorkStatusQueryKey {
  return [ENVIRONMENT_WORK_STATUS_QUERY_KEY, environmentId, mergeBaseBranch];
}

export function allEnvironmentWorkStatusQueryKeyPrefix() {
  return [ENVIRONMENT_WORK_STATUS_QUERY_KEY] as const;
}

export function environmentWorkStatusQueryKeyPrefix(environmentId: string) {
  return [ENVIRONMENT_WORK_STATUS_QUERY_KEY, environmentId] as const;
}

export function environmentPullRequestQueryKey(
  environmentId: string | null | undefined,
) {
  return ["environmentPullRequest", environmentId] as const;
}

export function environmentMergeBaseBranchesQueryKey(
  environmentId: string,
  query = "",
  limit = 50,
  selectedBranch = "",
) {
  return [
    ENVIRONMENT_MERGE_BASE_BRANCHES_QUERY_KEY,
    environmentId,
    query,
    limit,
    selectedBranch,
  ] as const;
}

export function allEnvironmentMergeBaseBranchesQueryKeyPrefix() {
  return [ENVIRONMENT_MERGE_BASE_BRANCHES_QUERY_KEY] as const;
}

export function environmentMergeBaseBranchesQueryKeyPrefix(
  environmentId: string,
) {
  return [ENVIRONMENT_MERGE_BASE_BRANCHES_QUERY_KEY, environmentId] as const;
}

export function threadTimelineQueryKey(threadId: string) {
  return [THREAD_TIMELINE_QUERY_KEY, threadId] as const;
}

export function threadConversationOutlineQueryKey(
  threadId: string,
  role: ThreadConversationOutlineRole,
) {
  return ["threadConversationOutline", threadId, role] as const;
}

export function threadConversationOutlineQueryKeyPrefix(threadId: string) {
  return ["threadConversationOutline", threadId] as const;
}

export function allThreadConversationOutlineQueryKeyPrefix() {
  return ["threadConversationOutline"] as const;
}

export function threadTimelineTurnSummaryDetailsQueryKey({
  itemId,
  sourceSeqEnd,
  sourceSeqStart,
  threadId,
  turnId,
}: ThreadTimelineTurnSummaryDetailsQueryIdentity) {
  return [
    "threadTimelineTurnSummaryDetails",
    threadId,
    turnId,
    sourceSeqStart,
    sourceSeqEnd,
    itemId,
  ] as const;
}

export function threadTimelineQueryKeyPrefix(threadId: string) {
  return [THREAD_TIMELINE_QUERY_KEY, threadId] as const;
}

export function allThreadTimelineQueryKeyPrefix() {
  return [THREAD_TIMELINE_QUERY_KEY] as const;
}

export function threadTimelineTurnSummaryDetailsQueryKeyPrefix(
  threadId: string,
) {
  return ["threadTimelineTurnSummaryDetails", threadId] as const;
}

export function allThreadTimelineTurnSummaryDetailsQueryKeyPrefix() {
  return ["threadTimelineTurnSummaryDetails"] as const;
}

export function environmentDiffTargetKey(
  target: WorkspaceDiffTarget | null | undefined,
): string | null {
  switch (target?.type) {
    case "commit":
      return target.sha;
    case "branch_committed":
    case "all":
      return target.mergeBaseBranch;
    default:
      return null;
  }
}

export function environmentDiffFilesQueryKey(
  environmentId: string,
  targetType: string | null,
  targetKey: string | null,
) {
  return [
    ENVIRONMENT_DIFF_FILES_QUERY_KEY,
    environmentId,
    targetType,
    targetKey,
  ] as const;
}

export function allEnvironmentDiffFilesQueryKeyPrefix() {
  return [ENVIRONMENT_DIFF_FILES_QUERY_KEY] as const;
}

export function environmentDiffFilesQueryKeyPrefix(environmentId: string) {
  return [ENVIRONMENT_DIFF_FILES_QUERY_KEY, environmentId] as const;
}

export function environmentDiffPatchQueryKey(
  environmentId: string,
  targetType: string | null,
  targetKey: string | null,
  path: string,
) {
  return [
    "environmentDiffPatch",
    environmentId,
    targetType,
    targetKey,
    path,
  ] as const;
}

export function allEnvironmentDiffPatchQueryKeyPrefix() {
  return ["environmentDiffPatch"] as const;
}

export function environmentDiffPatchQueryKeyPrefix(environmentId: string) {
  return ["environmentDiffPatch", environmentId] as const;
}

export function environmentDiffFileQueryKey(
  environmentId: string,
  targetType: string,
  targetKey: string | null,
  path: string,
  side: "old" | "new",
) {
  return [
    "environmentDiffFile",
    environmentId,
    targetType,
    targetKey,
    path,
    side,
  ] as const;
}

export function environmentFilePreviewQueryKey(
  environmentId: string | null | undefined,
  path: string | null,
  source: EnvironmentFilePreviewSource | null,
) {
  return ["environmentFilePreview", environmentId, path, source] as const;
}

export function allEnvironmentFilePreviewQueryKeyPrefix() {
  return ["environmentFilePreview"] as const;
}

export function environmentFilePreviewQueryKeyPrefix(environmentId: string) {
  return ["environmentFilePreview", environmentId] as const;
}

export function systemProvidersQueryKey(
  args: SystemProvidersQueryKeyArgs = {},
) {
  return [
    "systemProviders",
    args.environmentId ?? null,
    args.hostId ?? null,
    args.capability ?? null,
  ] as const;
}

export function allSystemProvidersQueryKeyPrefix() {
  return ["systemProviders"] as const;
}

export function systemMachineProvidersQueryKey() {
  return ["systemMachineProviders"] as const;
}

export function allSystemMachineProvidersQueryKeyPrefix() {
  return ["systemMachineProviders"] as const;
}

export function machineEnvironmentQueryKey(projectId: string | null) {
  return ["machine-environment", projectId] as const;
}

export function allMachineEnvironmentQueryKeyPrefix() {
  return ["machine-environment"] as const;
}

export function systemCliSkillsQueryKey() {
  return ["systemCliSkills"] as const;
}

export function systemConfigQueryKey() {
  return ["systemConfig"] as const;
}

export function uiPreferencesQueryKey() {
  return ["uiPreferences"] as const;
}

export function systemThemeQueryKey(themeId: string) {
  return ["systemTheme", themeId] as const;
}

export function allSystemThemesQueryKeyPrefix() {
  return ["systemTheme"] as const;
}

export function systemVersionQueryKey() {
  return ["systemVersion"] as const;
}

export function systemAppUpdateQueryKey() {
  return ["systemAppUpdate"] as const;
}

export function machineAccessQueryKeyPrefix() {
  return ["machineAccess"] as const;
}

export function serverMoveStatusQueryKey() {
  return ["serverMoveStatus"] as const;
}

export function hostProviderCliStatusQueryKey(hostId: string | null) {
  return ["hostProviderCliStatus", hostId] as const;
}

export function hostMacosPermissionsQueryKey(hostId: string | null) {
  return ["hostMacosPermissions", hostId] as const;
}

export function hostMacosSpotlightQueryKey(hostId: string | null) {
  return ["hostMacosSpotlight", hostId] as const;
}

export function systemProviderStatesQueryKey(
  args: Pick<SystemExecutionOptionsQueryKeyArgs, "environmentId" | "hostId">,
) {
  return ["systemProviderStates", args.environmentId, args.hostId] as const;
}

export function systemExecutionOptionsQueryKey({
  selectedModel,
  claudeProfileId,
  environmentId,
  hostId,
  providerId,
}: SystemExecutionOptionsQueryKeyArgs) {
  const key = [
    SYSTEM_EXECUTION_OPTIONS_QUERY_KEY,
    environmentId,
    hostId,
    providerId,
  ] as const;

  return selectedModel === undefined
    ? claudeProfileId === undefined
      ? key
      : ([...key, claudeProfileId] as const)
    : ([...key, claudeProfileId, selectedModel] as const);
}

export function allSystemExecutionOptionsQueryKeyPrefix() {
  return [SYSTEM_EXECUTION_OPTIONS_QUERY_KEY] as const;
}

export function systemExecutionOptionsEnvironmentQueryKeyPrefix(
  environmentId: string | null,
) {
  return [SYSTEM_EXECUTION_OPTIONS_QUERY_KEY, environmentId] as const;
}

export function hostPathExistenceQueryKey(
  hostId: string | null,
  paths: readonly string[],
) {
  return ["hostPathExistence", hostId, paths] as const;
}

export function hostPathExistenceQueryKeyPrefix() {
  return ["hostPathExistence"] as const;
}

export function projectSkillsQueryKey(projectId: string) {
  return ["projectSkills", projectId] as const;
}

export function pluginListQueryKey(enabled: boolean) {
  return ["plugin-list", enabled] as const;
}

export function allPluginListQueryKeyPrefix() {
  return ["plugin-list"] as const;
}

export function pluginSafeModeQueryKey() {
  return ["plugin-safe-mode"] as const;
}

export function pluginSettingsViewQueryKey(pluginId: string) {
  return ["plugin-settings-view", pluginId] as const;
}

export function allPluginSettingsViewQueryKeyPrefix() {
  return ["plugin-settings-view"] as const;
}

export function pluginContributionsQueryKey() {
  return ["plugin-contributions"] as const;
}

export function allPluginContributionsQueryKeyPrefix() {
  return ["plugin-contributions"] as const;
}

export function pluginSdkSettingsQueryKey(pluginId: string) {
  return ["plugin-settings", pluginId] as const;
}

export function allPluginSettingsQueryKeyPrefix() {
  return ["plugin-settings"] as const;
}

export function pluginUpdateCheckQueryKey(pluginId: string | null) {
  return ["plugins", "update-check", pluginId] as const;
}

export function pluginSourceQueryKey(pluginId: string) {
  return ["plugin-source", pluginId] as const;
}

export function allPluginSourceQueryKeyPrefix() {
  return ["plugin-source"] as const;
}

export function pluginCatalogSearchQueryKey(query: string) {
  return ["plugin-catalog-search", query] as const;
}

export function allPluginCatalogSearchQueryKeyPrefix() {
  return ["plugin-catalog-search"] as const;
}

export function pluginCatalogInstallPlanQueryKey(args: {
  entryId: string;
  marketplace?: string;
}) {
  return [
    "plugin-catalog-install-plan",
    args.marketplace ?? "",
    args.entryId,
  ] as const;
}

export function pluginMarketplacesQueryKey() {
  return ["plugin-marketplaces"] as const;
}

export function pluginInstallJobsQueryKey() {
  return ["plugin-install-jobs"] as const;
}

export function systemProviderCatalogQueryKey() {
  return ["systemProviderCatalog"] as const;
}

export function pluginUpdateJobsQueryKey() {
  return ["plugin-update-jobs"] as const;
}

export function claudeProfilesQueryKey(
  hostId: string | null,
  projectId: string,
) {
  return [CLAUDE_PROFILES_QUERY_KEY, hostId, projectId] as const;
}

export function claudeProfilesHostQueryKeyPrefix(hostId: string) {
  return [CLAUDE_PROFILES_QUERY_KEY, hostId] as const;
}

export function allClaudeProfilesQueryKeyPrefix() {
  return [CLAUDE_PROFILES_QUERY_KEY] as const;
}

export function allThreadTabsQueryKeyPrefix() {
  return ["threadTabs"] as const;
}

export function threadContinuationQueryKey(threadId: string) {
  return ["threadContinuations", threadId] as const;
}

export function projectIconQueryKey(
  projectId: string,
  hostId: string | null,
  path: string | null,
) {
  return ["sidebar-project-icon", projectId, hostId, path] as const;
}
