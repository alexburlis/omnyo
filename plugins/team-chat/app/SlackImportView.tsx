import { ImportFormSkeleton } from "./load-state";
import { LoadError } from "@omnyo/shared-ui/load-error";
import type { TeamChatRole } from "../contract-shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useErrorReporter,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import type { teamChatRpcContract } from "../contract";
import {
  DEFAULT_IMPORT_ATTACHMENT_BYTES,
  MAX_IMPORT_ATTACHMENT_BYTES,
  MAX_UPLOAD_CHUNK_BYTES,
  type SlackIdentitySummary,
  type SlackImportJob,
  type SlackImportProgress,
} from "../contract-shared";
import {
  getChatStore,
  subscribeChatRealtimeEvent,
  useTeamChatBootstrap,
} from "./state";
import { formatBytes } from "./types";

interface TeamMemberRosterItem {
  userId: string;
  role: TeamChatRole;
  displayName: string;
  handle: string;
  githubLogin: string | null;
}

interface TeamInviteRosterItem {
  id: string;
  expectedGithubLogin: string | null;
  acceptedAt: number | null;
  revokedAt: number | null;
}

const CAP_OPTIONS = [
  { label: "25 MB", value: 25 * 1024 * 1024 },
  { label: "100 MB (Recommended)", value: DEFAULT_IMPORT_ATTACHMENT_BYTES },
  { label: "250 MB", value: 250 * 1024 * 1024 },
  { label: "1 GB (Slack max)", value: MAX_IMPORT_ATTACHMENT_BYTES },
] as const;

export function SlackImportView({
  initialTab = "import",
  hideTitle = false,
}: {
  initialTab?: "import" | "export";
  hideTitle?: boolean;
}) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const reportError = experimental_useErrorReporter();
  const store = getChatStore(rpc);
  const initialCached = store.getSlackImportState();
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;
  const isOwner = bootstrap?.currentUserRole === "owner";

  const [activeTab, setActiveTab] = useState<"import" | "export">(initialTab);
  const [includeArchived, setIncludeArchived] = useState(true);
  const [includeArchivedInExport, setIncludeArchivedInExport] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [exportResult, setExportResult] = useState<{
    exportId: string;
    fileName: string;
    sizeBytes: number;
    downloadUrl: string;
    stats: {
      users: number;
      publicChannels: number;
      privateChannels: number;
      mpims: number;
      dms: number;
      messages: number;
      files: number;
      pins: number;
      bookmarks: number;
      userGroups: number;
      customEmojis: number;
    };
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [job, setJob] = useState<SlackImportJob | null>(
    () => initialCached?.job ?? null,
  );

  const [identities, setIdentities] = useState<SlackIdentitySummary[]>(
    () => initialCached?.identities ?? [],
  );

  const [skippedFilesCount, setSkippedFilesCount] = useState(
    () => initialCached?.skippedFilesCount ?? 0,
  );

  const [freeDiskBytes, setFreeDiskBytes] = useState(
    () => initialCached?.freeDiskBytes ?? 0,
  );

  const [maxAllowedBudgetBytes, setMaxAllowedBudgetBytes] = useState(
    () => initialCached?.maxAllowedBudgetBytes ?? 0,
  );

  const [loading, setLoading] = useState(() => initialCached === null);
  const [error, setError] = useState<string | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [subdomain, setSubdomain] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [uploadProgress, setUploadProgress] = useState<{
    sent: number;
    total: number;
    fileName: string;
  } | null>(null);

  const [perFileCapBytes, setPerFileCapBytes] = useState(
    DEFAULT_IMPORT_ATTACHMENT_BYTES,
  );

  const [totalBudgetGb, setTotalBudgetGb] = useState("5");

  const [selectedChannelIds, setSelectedChannelIds] =
    useState<ReadonlySet<string> | null>(null);

  const [liveProgress, setLiveProgress] = useState<SlackImportProgress | null>(
    () => initialCached?.job?.progress ?? null,
  );

  const [selectedInviteKeys, setSelectedInviteKeys] = useState<Set<string>>(
    new Set(),
  );

  const [githubByKey, setGithubByKey] = useState<Record<string, string>>({});

  const [joinUrlsByInviteId, setJoinUrlsByInviteId] = useState<
    Record<string, string>
  >({});

  const [linkTargetByKey, setLinkTargetByKey] = useState<
    Record<string, string>
  >({});

  const [teamFilter, setTeamFilter] = useState("");
  const [busyRowKeys, setBusyRowKeys] = useState<Set<string>>(new Set());

  const [teamMembers, setTeamMembers] = useState<TeamMemberRosterItem[]>([]);
  const [teamInvites, setTeamInvites] = useState<TeamInviteRosterItem[]>([]);
  const [busyAction, setBusyAction] = useState(false);
  const [forceNewUpload, setForceNewUpload] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshState = useCallback(async () => {
    if (!isOwner) return;

    setStateError(null);
    setLoading(store.getSlackImportState() === null);

    try {
      const state = await rpc.call(
        "slackImport.getState",
        {},
        { pageLoad: true },
      );

      store.setSlackImportState({
        job: state.job,
        identities: state.identities,
        skippedFilesCount: state.skippedFilesCount,
        freeDiskBytes: state.freeDiskBytes,
        maxAllowedBudgetBytes: state.maxAllowedBudgetBytes,
      });
      setJob(state.job);
      setIdentities(state.identities);
      setSkippedFilesCount(state.skippedFilesCount);
      setFreeDiskBytes(state.freeDiskBytes);
      setMaxAllowedBudgetBytes(state.maxAllowedBudgetBytes);
      setLiveProgress(state.job?.progress ?? null);

      const defaultSelected = new Set<string>();

      for (const id of state.identities) {
        if (
          !id.isBot &&
          !id.isDeleted &&
          !id.isExternal &&
          id.claimState === "unclaimed" &&
          !id.inviteId
        ) {
          defaultSelected.add(`${id.slackTeamId}:${id.slackUserId}`);
        }
      }

      setSelectedInviteKeys((prev) => (prev.size > 0 ? prev : defaultSelected));

      if (state.job?.summary) {
        const capGb = Math.max(
          0.1,
          Math.min(5, state.maxAllowedBudgetBytes / (1024 * 1024 * 1024) || 5),
        );

        setTotalBudgetGb(capGb.toFixed(1).replace(/\.0$/u, ""));
      }
    } catch (err) {
      setStateError(
        err instanceof Error
          ? err.message
          : "Failed to load Slack import state",
      );
    } finally {
      setLoading(false);
    }
  }, [isOwner, rpc, store]);

  const loadTeamRoster = useCallback(
    async (requireSync: boolean) => {
      const endpoint = requireSync
        ? "/api/v1/team/members?requireSync=1"
        : "/api/v1/team/members";

      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const readRoster = async () => {
        const res = await fetch(
          endpoint,
          requireSync ? undefined : { signal: controller.signal },
        );

        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: { message?: string };
            message?: string;
          } | null;

          throw new Error(
            payload?.error?.message ??
              payload?.message ??
              `Team sync failed (${res.status})`,
          );
        }

        const data = (await res.json()) as {
          members?: TeamMemberRosterItem[];
          invites?: TeamInviteRosterItem[];
        };

        return data;
      };

      try {
        const data = requireSync
          ? await readRoster()
          : await Promise.race([
              readRoster(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  reject(
                    new Error("Loading teammates took longer than 5 seconds."),
                  );
                  controller.abort();
                }, 5_000);
              }),
            ]);

        setTeamMembers(data.members ?? []);
        setTeamInvites(data.invites ?? []);
      } catch (cause) {
        throw reportError("Load Team roster", cause);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    [reportError],
  );

  const refreshRoster = useCallback(async () => {
    setRosterError(null);

    try {
      await loadTeamRoster(false);
    } catch (err) {
      setRosterError(
        err instanceof Error ? err.message : "Could not load teammates",
      );
    }
  }, [loadTeamRoster]);

  useEffect(() => {
    void refreshState();

    if (isOwner) {
      void refreshRoster();
    }
  }, [isOwner, refreshRoster, refreshState]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "import.progress") {
          setLiveProgress({
            phase: event.phase ?? "Importing",
            processedChannels: event.processedChannels ?? 0,
            totalChannels: event.totalChannels ?? 0,
            processedMessages: event.processedMessages ?? 0,
            totalMessages: event.totalMessages ?? 0,
            downloadedFiles: event.downloadedFiles ?? 0,
            downloadedBytes: event.downloadedBytes ?? 0,
            skippedFiles: event.skippedFiles ?? 0,
            currentChannelName: event.currentChannelName ?? null,
          });

          if (
            event.status === "completed" ||
            event.status === "failed" ||
            event.status === "cancelled"
          ) {
            if (event.status === "completed" && typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("omnyo:onboarding-slack-imported"),
              );
            }

            void refreshState();
            bootstrapState.invalidate();
          }
        } else if (event.type === "channel.updated") {
          void refreshState();
        }
      }),
    [bootstrapState, refreshState],
  );

  const exportUrl = useMemo(() => {
    const clean = subdomain
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/gu, "");

    return clean
      ? `https://${clean}.slack.com/services/export`
      : "https://my.slack.com/services/export";
  }, [subdomain]);

  const humanIdentities = useMemo(
    () =>
      identities.filter((id) => !id.isBot && !id.isDeleted && !id.isExternal),
    [identities],
  );

  const filteredHumanIdentities = useMemo(() => {
    const q = teamFilter.trim().toLowerCase();

    if (!q) return humanIdentities;

    return humanIdentities.filter(
      (id) =>
        id.displayName.toLowerCase().includes(q) ||
        id.slackUsername.toLowerCase().includes(q),
    );
  }, [humanIdentities, teamFilter]);

  const secondaryIdentities = useMemo(
    () => identities.filter((id) => id.isBot || id.isDeleted || id.isExternal),
    [identities],
  );

  const inviteStatusById = useMemo(
    () => new Map(teamInvites.map((inv) => [inv.id, inv])),
    [teamInvites],
  );

  const handleZipFile = async (file: File) => {
    setError(null);
    setNotice(null);
    setUploading(true);
    setForceNewUpload(false);
    setUploadProgress({ sent: 0, total: file.size, fileName: file.name });

    try {
      const initRes = await fetch(
        "/api/v1/plugins/team-chat/http/slack-import/upload-init",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            fileName: file.name || "slack-export.zip",
            sizeBytes: file.size,
          }),
        },
      );

      if (!initRes.ok) {
        const body = (await initRes.json().catch(() => null)) as {
          error?: string;
        } | null;

        throw new Error(
          body?.error ?? `Upload init failed (${initRes.status})`,
        );
      }

      const { uploadId, maxChunkBytes } = (await initRes.json()) as {
        uploadId: string;
        maxChunkBytes: number;
      };

      const chunkSize = Math.min(maxChunkBytes, MAX_UPLOAD_CHUNK_BYTES);
      let offset = 0;

      while (offset < file.size) {
        const slice = file.slice(
          offset,
          Math.min(offset + chunkSize, file.size),
        );

        const chunkRes = await fetch(
          `/api/v1/plugins/team-chat/http/slack-import/upload-chunk?uploadId=${encodeURIComponent(uploadId)}`,
          {
            method: "POST",
            headers: {
              "content-type": "application/octet-stream",
              "x-omnyo-upload": "1",
              "x-chunk-offset": String(offset),
            },
            body: slice,
          },
        );

        if (!chunkRes.ok) {
          const body = (await chunkRes.json().catch(() => null)) as {
            error?: string;
          } | null;

          throw new Error(
            body?.error ?? `Upload chunk failed (${chunkRes.status})`,
          );
        }

        offset += slice.size;
        setUploadProgress({
          sent: offset,
          total: file.size,
          fileName: file.name,
        });
      }

      const completeRes = await fetch(
        "/api/v1/plugins/team-chat/http/slack-import/upload-complete",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uploadId }),
        },
      );

      if (!completeRes.ok) {
        const body = (await completeRes.json().catch(() => null)) as {
          error?: string;
        } | null;

        throw new Error(
          body?.error ?? `ZIP scan failed (${completeRes.status})`,
        );
      }

      setSelectedChannelIds(null);
      await refreshState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload ZIP");
    } finally {
      setUploading(false);
    }
  };

  const handleStartImport = async () => {
    if (!job) return;
    const prevJob = job;
    const prevProgress = liveProgress;
    setError(null);
    setNotice(null);
    setBusyAction(true);

    const optimisticProgress: SlackImportProgress = {
      phase: "Starting import",
      processedChannels: 0,
      totalChannels:
        selectedChannelIds?.size ?? job.summary?.publicChannelCount ?? 0,
      processedMessages: 0,
      totalMessages: job.summary?.totalMessages ?? 0,
      downloadedFiles: 0,
      downloadedBytes: 0,
      skippedFiles: 0,
      currentChannelName: null,
    };

    setJob({ ...job, status: "running", progress: optimisticProgress });
    setLiveProgress(optimisticProgress);

    try {
      const parsedGb = Number.parseFloat(totalBudgetGb);

      const requestedBudgetBytes =
        Number.isFinite(parsedGb) && parsedGb >= 0
          ? Math.round(parsedGb * 1024 * 1024 * 1024)
          : undefined;

      await rpc.call("slackImport.start", {
        jobId: job.id,
        perFileCapBytes,
        totalBudgetBytes: requestedBudgetBytes,
        includeArchived,
        ...(selectedChannelIds
          ? { selectedChannelIds: [...selectedChannelIds] }
          : {}),
      });
      await refreshState();
      bootstrapState.invalidate();
    } catch (err) {
      setJob(prevJob);
      setLiveProgress(prevProgress);
      setError(
        err instanceof Error ? err.message : "Could not start Slack import",
      );
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateExport = async () => {
    setError(null);
    setNotice(null);
    setExporting(true);

    try {
      const result = await rpc.call("slackExport.create", {
        includeArchived: includeArchivedInExport,
      });

      setExportResult(result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not export workspace",
      );
    } finally {
      setExporting(false);
    }
  };

  const handleCancelImport = async () => {
    if (!job) return;
    const prevJob = job;
    setBusyAction(true);
    setJob({ ...job, status: "cancelled" });

    try {
      await rpc.call("slackImport.cancel", { jobId: job.id });
      await refreshState();
    } catch (err) {
      setJob(prevJob);
      setError(err instanceof Error ? err.message : "Could not cancel import");
    } finally {
      setBusyAction(false);
    }
  };

  const handleDownloadSkippedCsv = async () => {
    if (!job) return;
    setBusyAction(true);

    try {
      const res = await rpc.call("slackImport.exportSkippedCsv", {
        jobId: job.id,
      });

      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = res.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export CSV");
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateSelectedInvites = async () => {
    const targets = humanIdentities.filter((id) =>
      selectedInviteKeys.has(`${id.slackTeamId}:${id.slackUserId}`),
    );

    if (targets.length === 0) return;
    setBusyAction(true);
    setError(null);
    setNotice(null);

    const createdRecords: Array<{
      slackTeamId: string;
      slackUserId: string;
      inviteId: string;
      expectedGithubLogin: string | null;
    }> = [];

    const nextUrls: Record<string, string> = { ...joinUrlsByInviteId };

    try {
      const settled = await Promise.allSettled(
        targets.map(async (person) => {
          const key = `${person.slackTeamId}:${person.slackUserId}`;
          const gh = (githubByKey[key] ?? "").trim() || null;

          const res = await fetch("/api/v1/team/invites", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              expectedGithubLogin: gh,
              note: `Slack: ${person.displayName} (@${person.slackUsername})`,
            }),
          });

          if (!res.ok) {
            const payload = (await res.json().catch(() => null)) as {
              error?: { message?: string };
              message?: string;
            } | null;

            throw new Error(
              payload?.error?.message ??
                payload?.message ??
                `Could not create invite for @${person.slackUsername}`,
            );
          }

          const data = (await res.json()) as {
            invite: { id: string };
            joinUrl: string;
          };

          return {
            person,
            inviteId: data.invite.id,
            joinUrl: data.joinUrl,
            gh,
          };
        }),
      );

      let firstError: string | null = null;

      for (const item of settled) {
        if (item.status === "fulfilled") {
          const { person, inviteId, joinUrl, gh } = item.value;
          nextUrls[inviteId] = joinUrl;
          createdRecords.push({
            slackTeamId: person.slackTeamId,
            slackUserId: person.slackUserId,
            inviteId,
            expectedGithubLogin: gh,
          });
        } else if (!firstError) {
          firstError =
            item.reason instanceof Error
              ? item.reason.message
              : "Failed creating an invite link";
        }
      }

      if (createdRecords.length > 0) {
        await rpc.call("slackImport.recordInvites", {
          invites: createdRecords,
        });
        setJoinUrlsByInviteId(nextUrls);
        await Promise.all([refreshState(), loadTeamRoster(false)]);
      }

      if (firstError) {
        setError(firstError);
      }

      if (createdRecords.length > 0) {
        setNotice(
          `Created ${createdRecords.length} invite link${createdRecords.length === 1 ? "" : "s"}.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed creating invite links",
      );
    } finally {
      setBusyAction(false);
    }
  };

  const handleRegenerateInvite = async (person: SlackIdentitySummary) => {
    const key = `${person.slackTeamId}:${person.slackUserId}`;

    setBusyRowKeys((prev) => {
      const next = new Set(prev);
      next.add(key);

      return next;
    });
    setError(null);

    try {
      const gh =
        (githubByKey[key] ?? person.expectedGithubLogin ?? "").trim() || null;

      const res = await fetch("/api/v1/team/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedGithubLogin: gh,
          note: `Slack: ${person.displayName} (@${person.slackUsername})`,
        }),
      });

      if (!res.ok) {
        throw new Error(`Could not regenerate invite (${res.status})`);
      }

      const data = (await res.json()) as {
        invite: { id: string };
        joinUrl: string;
      };

      await rpc.call("slackImport.recordInvites", {
        invites: [
          {
            slackTeamId: person.slackTeamId,
            slackUserId: person.slackUserId,
            inviteId: data.invite.id,
            expectedGithubLogin: gh,
          },
        ],
      });
      setJoinUrlsByInviteId((prev) => ({
        ...prev,
        [data.invite.id]: data.joinUrl,
      }));
      await Promise.all([refreshState(), loadTeamRoster(false)]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not regenerate invite",
      );
    } finally {
      setBusyRowKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);

        return next;
      });
    }
  };

  const handleLinkOrConfirm = async (
    person: SlackIdentitySummary,
    targetUserId: string,
  ) => {
    if (!targetUserId) return;
    const key = `${person.slackTeamId}:${person.slackUserId}`;
    const prevIdentities = identities;

    setBusyRowKeys((prev) => {
      const next = new Set(prev);
      next.add(key);

      return next;
    });
    setError(null);
    setNotice(null);
    setIdentities((prev) =>
      prev.map((id) =>
        id.slackTeamId === person.slackTeamId &&
        id.slackUserId === person.slackUserId
          ? {
              ...id,
              claimState: "verified",
              claimedUserId: targetUserId,
            }
          : id,
      ),
    );

    try {
      await rpc.call("slackImport.claimIdentity", {
        slackTeamId: person.slackTeamId,
        slackUserId: person.slackUserId,
        targetUserId,
      });
      await refreshState();
      bootstrapState.invalidate();
      setNotice(`Linked @${person.slackUsername} to workspace member.`);
    } catch (err) {
      setIdentities(prevIdentities);
      setError(
        err instanceof Error ? err.message : "Could not confirm teammate link",
      );
    } finally {
      setBusyRowKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);

        return next;
      });
    }
  };

  const handleRecheckJoins = async () => {
    setBusyAction(true);
    setError(null);
    setNotice(null);

    try {
      await loadTeamRoster(true);
      await refreshState();
      bootstrapState.invalidate();
      setNotice("Synced latest joins from relay.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed syncing joins");
    } finally {
      setBusyAction(false);
    }
  };

  const handleCopyAllLinks = () => {
    const lines: string[] = [];

    for (const person of humanIdentities) {
      if (!person.inviteId) continue;
      const url = joinUrlsByInviteId[person.inviteId];

      if (url) {
        lines.push(`${person.displayName} (@${person.slackUsername}): ${url}`);
      }
    }

    if (lines.length === 0) return;

    void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      setNotice(`Copied ${lines.length} invite link(s) to clipboard.`);
    });
  };

  if (!bootstrap) {
    return bootstrapState.error != null ? (
      <LoadError
        title="Workspace unavailable"
        message={
          bootstrapState.error instanceof Error
            ? bootstrapState.error.message
            : "Could not load workspace"
        }
        onRetry={bootstrapState.invalidate}
        className="m-6"
      />
    ) : (
      <div className="m-6">
        <ImportFormSkeleton label="Loading workspace" />
      </div>
    );
  }

  if (!isOwner) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <p className="text-sm font-semibold text-foreground">
            Workspace owner required
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Only the workspace owner can import Slack workspace exports or send
            team invite links.
          </p>
        </div>
      </div>
    );
  }

  const showUploadStep =
    forceNewUpload ||
    !job ||
    job.status === "uploaded" ||
    job.status === "cancelled" ||
    (job.status === "failed" && !job.summary);

  const summary = job?.summary ?? null;

  const totalCreatedInviteUrls = humanIdentities.filter(
    (p) => p.inviteId && joinUrlsByInviteId[p.inviteId],
  ).length;

  const activeImportStep =
    !showUploadStep && job
      ? job.status === "completed" ||
        (job.status === "failed" && job.summary !== null)
        ? 3
        : job.status === "running"
          ? 2
          : 2
      : 1;

  return (
    <div data-testid="slack-import-view" className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {!hideTitle ? (
              <h2 className="text-lg font-semibold text-foreground">
                {activeTab === "export"
                  ? "Export workspace to Slack format"
                  : "Import workspace from Slack"}
              </h2>
            ) : null}
            <p
              className={`${hideTitle ? "" : "mt-1 "}text-sm text-muted-foreground`}
            >
              {activeTab === "export"
                ? "Download a Slack-compatible Export ZIP of your Omnyo channels, DMs, threads, pins, bookmarks, user groups, custom emojis, and attachments."
                : "Bring Slack channels, archived history, threads, pins, bookmarks, custom emojis, files, and teammate permissions into Omnyo using Slack's Export ZIP."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("import")}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === "import"
                    ? "bg-state-active text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Import from Slack
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("export")}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  activeTab === "export"
                    ? "bg-state-active text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Export to Slack ZIP
              </button>
            </div>
            {activeTab === "import" && job && !showUploadStep ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={job.status === "running"}
                onClick={() => setForceNewUpload(true)}
              >
                Import another export
              </Button>
            ) : null}
          </div>
        </div>

        {activeTab === "import" ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {[
              { step: 1, label: "1. Upload ZIP" },
              { step: 2, label: "2. Review & Start" },
              { step: 3, label: "3. Invite Team" },
            ].map((item) => {
              const reached = activeImportStep >= item.step;
              const current = activeImportStep === item.step;

              return (
                <span
                  key={item.step}
                  className={`rounded-full border px-2.5 py-0.5 font-medium ${
                    current
                      ? "border-foreground/40 bg-state-active text-foreground"
                      : reached
                        ? "border-border bg-card text-foreground"
                        : "border-border text-muted-foreground"
                  }`}
                >
                  {item.label}
                </span>
              );
            })}
          </div>
        ) : null}

        {stateError ? (
          <LoadError
            title="Slack importer unavailable"
            message={stateError}
            onRetry={() => void refreshState()}
          />
        ) : null}
        {rosterError ? (
          <LoadError
            title="Teammates unavailable"
            message={rosterError}
            onRetry={() => void refreshRoster()}
          />
        ) : null}
        {error ? (
          <Notice
            role="alert"
            tone="error"
            actions={
              <Button
                type="button"
                size="xs"
                variant="soft"
                onClick={() => setError(null)}
              >
                Dismiss
              </Button>
            }
          >
            {error}
          </Notice>
        ) : null}

        {notice ? <Notice tone="success">{notice}</Notice> : null}

        {activeTab === "import" && loading ? (
          <ImportFormSkeleton />
        ) : activeTab === "import" && stateError && !job ? null : activeTab ===
          "export" ? (
          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <div className="space-y-2">
              <h3 className="text-base font-semibold text-foreground">
                Slack Workspace Export ZIP
              </h3>
              <p className="text-xs text-muted-foreground">
                Generates a standard Slack Export archive containing{" "}
                <code>users.json</code>, <code>channels.json</code>,{" "}
                <code>groups.json</code>, <code>mpims.json</code>,{" "}
                <code>dms.json</code>, <code>usergroups.json</code>,{" "}
                <code>emoji.json</code>, daily message logs, and embedded files
                in <code>__uploads/</code> and <code>__emojis/</code>.
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={includeArchivedInExport}
                onChange={(e) => setIncludeArchivedInExport(e.target.checked)}
              />
              <span>Include archived channels</span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={exporting}
                onClick={() => {
                  void handleCreateExport();
                }}
              >
                {exporting ? (
                  <>
                    <Icon
                      name="Spinner"
                      className="mr-1.5 size-3.5 animate-spin"
                    />
                    Building ZIP…
                  </>
                ) : (
                  <>
                    <Icon name="Download" className="mr-1.5 size-3.5" />
                    Generate Slack Export ZIP
                  </>
                )}
              </Button>
            </div>

            {exportResult ? (
              <div className="space-y-3 rounded-lg border border-border bg-background p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {exportResult.fileName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {(
                        exportResult.stats.publicChannels +
                        exportResult.stats.privateChannels +
                        exportResult.stats.mpims +
                        exportResult.stats.dms
                      ).toLocaleString()}{" "}
                      conversations ·{" "}
                      {exportResult.stats.messages.toLocaleString()} messages ·{" "}
                      {exportResult.stats.users} users ·{" "}
                      {formatBytes(exportResult.sizeBytes)}
                    </p>
                  </div>
                  <a
                    href={exportResult.downloadUrl}
                    download={exportResult.fileName}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    <Icon name="Download" className="size-3.5" />
                    Download ZIP
                  </a>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            {showUploadStep ? (
              <div className="space-y-4 rounded-xl border border-border bg-card p-5">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="min-w-48 flex-1 space-y-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        Slack workspace subdomain (optional)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          value={subdomain}
                          onChange={(e) => setSubdomain(e.target.value)}
                          placeholder="acme"
                          aria-label="Slack workspace subdomain"
                        />
                        <span className="text-xs text-muted-foreground">
                          .slack.com
                        </span>
                      </div>
                    </label>
                    <a
                      href={exportUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      <span>Open Slack Export Page</span>
                      <Icon name="ExternalLink" className="size-3.5" />
                    </a>
                  </div>

                  <ol className="list-inside list-decimal space-y-1 text-xs text-muted-foreground">
                    <li>
                      Sign in as a Slack Workspace Owner or Admin on
                      Slack&apos;s Export page.
                    </li>
                    <li>
                      Choose{" "}
                      <span className="font-medium text-foreground">
                        Entire history
                      </span>{" "}
                      (Business+ / Enterprise exports include private channels
                      and DMs) and click{" "}
                      <span className="font-medium text-foreground">
                        Start Export
                      </span>
                      .
                    </li>
                    <li>
                      Download the finished{" "}
                      <span className="font-mono">.zip</span> archive and drop
                      it below.
                    </li>
                  </ol>
                </div>

                <div
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    const dropped = event.dataTransfer.files[0];

                    if (dropped) {
                      void handleZipFile(dropped);
                    }
                  }}
                  className={`rounded-lg border-2 border-dashed p-8 text-center transition-colors ${
                    dragging
                      ? "border-primary bg-state-hover"
                      : "border-border bg-background/50"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".zip,application/zip"
                    className="hidden"
                    aria-label="Choose Slack export ZIP"
                    onChange={(event) => {
                      const chosen = event.target.files?.[0];

                      if (chosen) {
                        void handleZipFile(chosen);
                      }
                    }}
                  />
                  {uploading && uploadProgress ? (
                    <div className="mx-auto max-w-sm space-y-2">
                      <p className="text-sm font-medium text-foreground">
                        Uploading and scanning {uploadProgress.fileName}…
                      </p>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full bg-primary transition-all"
                          style={{
                            width: `${
                              uploadProgress.total > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (uploadProgress.sent /
                                        uploadProgress.total) *
                                        100,
                                    ),
                                  )
                                : 100
                            }%`,
                          }}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {formatBytes(uploadProgress.sent)} of{" "}
                        {formatBytes(uploadProgress.total)}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm font-medium text-foreground">
                        Drop your Slack export .zip here
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Files stay strictly local on your server. Nothing is
                        posted to Slack.
                      </p>
                      <div className="pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          Choose .zip file
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {!showUploadStep && job && job.status === "scanned" && summary ? (
              <div className="space-y-4 rounded-xl border border-border bg-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">
                      Ready to import: {summary.slackTeamName}
                    </h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Scope:{" "}
                      <span className="font-medium text-foreground">
                        {summary.exportScope === "full_with_private_and_dms"
                          ? "Full workspace export (with Private channels & DMs)"
                          : "Public channels only (Standard Slack export)"}
                      </span>
                    </p>
                  </div>
                  <Button
                    type="button"
                    disabled={busyAction}
                    onClick={() => {
                      void handleStartImport();
                    }}
                  >
                    Import Workspace
                  </Button>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-border bg-background p-3">
                    <p className="text-xs text-muted-foreground">Channels</p>
                    <p className="mt-1 text-base font-semibold text-foreground">
                      {summary.publicChannelCount + summary.privateChannelCount}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {summary.publicChannelCount} public ·{" "}
                      {summary.privateChannelCount} private
                      {(summary.archivedChannelCount ?? 0) > 0
                        ? ` · ${summary.archivedChannelCount} archived`
                        : ""}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-background p-3">
                    <p className="text-xs text-muted-foreground">
                      Direct messages
                    </p>
                    <p className="mt-1 text-base font-semibold text-foreground">
                      {summary.dmCount + summary.mpimCount}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {summary.mpimCount} group ·{" "}
                      {summary.skippedEmptyOrSlackbotDmCount} empty/slackbot
                      skipped
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-background p-3">
                    <p className="text-xs text-muted-foreground">Messages</p>
                    <p className="mt-1 text-base font-semibold text-foreground">
                      {summary.totalMessages.toLocaleString()}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {summary.activeHumanUserCount} active teammates
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-background p-3">
                    <p className="text-xs text-muted-foreground">Attachments</p>
                    <p className="mt-1 text-base font-semibold text-foreground">
                      {formatBytes(summary.eligibleFileBytes)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {formatBytes(freeDiskBytes)} disk free
                    </p>
                  </div>
                </div>

                {(() => {
                  const totalBookmarks = summary.channels.reduce(
                    (acc, ch) => acc + (ch.bookmarkCount ?? 0),
                    0,
                  );

                  if (
                    (summary.userGroupCount ?? 0) +
                      (summary.customEmojiCount ?? 0) +
                      (summary.pinnedMessageCount ?? 0) +
                      totalBookmarks +
                      (summary.canvasCount ?? 0) +
                      (summary.listCount ?? 0) +
                      (summary.embeddedFileCount ?? 0) ===
                    0
                  ) {
                    return null;
                  }

                  return (
                    <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                      {(summary.userGroupCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.userGroupCount} user groups
                        </span>
                      ) : null}
                      {(summary.customEmojiCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.customEmojiCount} custom emojis
                        </span>
                      ) : null}
                      {(summary.pinnedMessageCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.pinnedMessageCount} pins
                        </span>
                      ) : null}
                      {totalBookmarks > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {totalBookmarks} bookmarks
                        </span>
                      ) : null}
                      {(summary.canvasCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.canvasCount} canvases
                        </span>
                      ) : null}
                      {(summary.listCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.listCount} lists
                        </span>
                      ) : null}
                      {(summary.embeddedFileCount ?? 0) > 0 ? (
                        <span className="rounded border border-border px-2 py-0.5">
                          {summary.embeddedFileCount} embedded ZIP files
                        </span>
                      ) : null}
                    </div>
                  );
                })()}

                <details className="rounded-lg border border-border bg-background/60 p-3 text-xs">
                  <summary className="cursor-pointer font-medium text-foreground">
                    Customize import limits & channels
                  </summary>
                  <div className="mt-3 space-y-4">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <input
                        type="checkbox"
                        checked={includeArchived}
                        onChange={(e) => setIncludeArchived(e.target.checked)}
                      />
                      <span>Include archived channels (read-only)</span>
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="font-medium text-muted-foreground">
                          Max attachment size per file
                        </span>
                        <select
                          value={perFileCapBytes}
                          onChange={(e) =>
                            setPerFileCapBytes(
                              Number.parseInt(e.target.value, 10),
                            )
                          }
                          className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
                        >
                          {CAP_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-muted-foreground">
                          Total workspace attachment budget (GB, max{" "}
                          {(
                            maxAllowedBudgetBytes /
                            (1024 * 1024 * 1024)
                          ).toFixed(1)}{" "}
                          GB)
                        </span>
                        <Input
                          type="number"
                          min="0"
                          step="0.5"
                          value={totalBudgetGb}
                          onChange={(e) => setTotalBudgetGb(e.target.value)}
                        />
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-muted-foreground">
                          Channels to import ({summary.channels.length})
                        </span>
                        <button
                          type="button"
                          className="text-xs font-medium text-primary hover:underline"
                          onClick={() => setSelectedChannelIds(null)}
                        >
                          Select all
                        </button>
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                        {summary.channels.map((ch) => {
                          const checked =
                            selectedChannelIds === null ||
                            selectedChannelIds.has(ch.slackChannelId);

                          return (
                            <label
                              key={ch.slackChannelId}
                              className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-state-hover"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(event) => {
                                    const current =
                                      selectedChannelIds ??
                                      new Set(
                                        summary.channels.map(
                                          (c) => c.slackChannelId,
                                        ),
                                      );

                                    const next = new Set(current);

                                    if (event.target.checked) {
                                      next.add(ch.slackChannelId);
                                    } else {
                                      next.delete(ch.slackChannelId);
                                    }

                                    setSelectedChannelIds(next);
                                  }}
                                />
                                <span className="font-medium text-foreground">
                                  {ch.slackKind === "public" ? "#" : ""}
                                  {ch.name}
                                </span>
                                <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">
                                  {ch.slackKind}
                                </span>
                                {ch.isArchived ? (
                                  <span className="rounded border border-border bg-muted px-1 text-[10px] text-muted-foreground">
                                    archived
                                  </span>
                                ) : null}
                              </span>
                              <span className="text-muted-foreground">
                                {ch.messageCount} msgs
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </details>
              </div>
            ) : null}

            {!showUploadStep && job && job.status === "running" ? (
              <div className="space-y-3 rounded-xl border border-border bg-card p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Icon
                      name="Spinner"
                      className="size-4 animate-spin text-primary"
                    />
                    <span className="text-sm font-semibold text-foreground">
                      {liveProgress?.phase ?? "Importing workspace…"}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyAction}
                    onClick={() => {
                      void handleCancelImport();
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{
                      width: `${
                        liveProgress && liveProgress.totalChannels > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (liveProgress.processedChannels /
                                  liveProgress.totalChannels) *
                                  100,
                              ),
                            )
                          : 15
                      }%`,
                    }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {liveProgress?.processedChannels ?? 0}/
                  {liveProgress?.totalChannels ?? 0} channels ·{" "}
                  {liveProgress?.processedMessages ?? 0} messages ·{" "}
                  {liveProgress?.downloadedFiles ?? 0} files downloaded (
                  {liveProgress?.skippedFiles ?? 0} skipped)
                </p>
              </div>
            ) : null}

            {!showUploadStep &&
            job &&
            (job.status === "completed" ||
              (job.status === "failed" && job.summary !== null)) ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">
                      {job.status === "completed"
                        ? "Slack workspace imported"
                        : "Import interrupted"}
                    </h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {liveProgress?.processedChannels ?? 0} channels ·{" "}
                      {liveProgress?.processedMessages ?? 0} messages ·{" "}
                      {liveProgress?.downloadedFiles ?? 0} files imported
                      {skippedFilesCount > 0
                        ? ` · ${skippedFilesCount} skipped/oversized files`
                        : ""}
                    </p>
                  </div>
                  {skippedFilesCount > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyAction}
                      onClick={() => {
                        void handleDownloadSkippedCsv();
                      }}
                    >
                      Download Skipped Files CSV ({skippedFilesCount})
                    </Button>
                  ) : null}
                </div>

                {humanIdentities.length > 0 ? (
                  <div className="space-y-4 rounded-xl border border-border bg-card p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-base font-semibold text-foreground">
                          Invite your Slack team ({humanIdentities.length})
                        </h3>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Create invite links or link existing Omnyo members so
                          teammates automatically step into their historical
                          channels and DMs.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyAction}
                          onClick={() => {
                            void handleRecheckJoins();
                          }}
                        >
                          Re-check Joins
                        </Button>
                        {totalCreatedInviteUrls > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={handleCopyAllLinks}
                          >
                            Copy All Invite Links ({totalCreatedInviteUrls})
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyAction || selectedInviteKeys.size === 0}
                          onClick={() => {
                            void handleCreateSelectedInvites();
                          }}
                        >
                          Create Invite Links ({selectedInviteKeys.size})
                        </Button>
                      </div>
                    </div>

                    {humanIdentities.length > 0 ? (
                      <Input
                        value={teamFilter}
                        onChange={(e) => setTeamFilter(e.target.value)}
                        placeholder="Filter teammates..."
                        className="h-8 text-xs"
                      />
                    ) : null}

                    <div className="divide-y divide-border rounded-lg border border-border">
                      {filteredHumanIdentities.map((person) => {
                        const key = `${person.slackTeamId}:${person.slackUserId}`;
                        const checked = selectedInviteKeys.has(key);
                        const rowBusy = busyAction || busyRowKeys.has(key);

                        const invite = person.inviteId
                          ? inviteStatusById.get(person.inviteId)
                          : undefined;

                        const createdUrl = person.inviteId
                          ? joinUrlsByInviteId[person.inviteId]
                          : undefined;

                        return (
                          <div
                            key={key}
                            className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs"
                          >
                            <label className="flex min-w-44 items-center gap-2.5">
                              <input
                                type="checkbox"
                                disabled={
                                  person.claimState === "verified" ||
                                  Boolean(person.inviteId && !invite?.revokedAt)
                                }
                                checked={checked}
                                onChange={(event) => {
                                  setSelectedInviteKeys((prev) => {
                                    const next = new Set(prev);

                                    if (event.target.checked) {
                                      next.add(key);
                                    } else {
                                      next.delete(key);
                                    }

                                    return next;
                                  });
                                }}
                              />
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-foreground">
                                    {person.displayName}
                                  </span>
                                  <span className="text-muted-foreground">
                                    @{person.slackUsername}
                                  </span>
                                  {person.claimState === "verified" ? (
                                    <span className="rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                                      Joined & Verified
                                    </span>
                                  ) : person.claimState === "public_only" ? (
                                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                                      Pending Confirmation
                                    </span>
                                  ) : null}
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                  {person.channelCount} channels ·{" "}
                                  {person.privateChannelCount} private ·{" "}
                                  {person.dmCount} DMs
                                </p>
                              </div>
                            </label>

                            <div className="flex flex-wrap items-center gap-2">
                              {person.claimState === "public_only" &&
                              person.claimedUserId ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={rowBusy}
                                  onClick={() => {
                                    void handleLinkOrConfirm(
                                      person,
                                      person.claimedUserId!,
                                    );
                                  }}
                                >
                                  Confirm private/DM access
                                </Button>
                              ) : null}

                              {person.claimState !== "verified" ? (
                                <>
                                  {!person.inviteId || invite?.revokedAt ? (
                                    <Input
                                      value={githubByKey[key] ?? ""}
                                      onChange={(e) =>
                                        setGithubByKey((prev) => ({
                                          ...prev,
                                          [key]: e.target.value,
                                        }))
                                      }
                                      placeholder="GitHub username (optional)"
                                      aria-label={`GitHub username for ${person.displayName}`}
                                      className="h-8 w-44 text-xs"
                                    />
                                  ) : null}

                                  {createdUrl ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        void navigator.clipboard
                                          ?.writeText(createdUrl)
                                          .then(() =>
                                            setNotice(
                                              `Copied invite link for @${person.slackUsername}.`,
                                            ),
                                          );
                                      }}
                                    >
                                      Copy link
                                    </Button>
                                  ) : person.inviteId ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={rowBusy}
                                      onClick={() => {
                                        void handleRegenerateInvite(person);
                                      }}
                                    >
                                      Regenerate link
                                    </Button>
                                  ) : null}

                                  {teamMembers.length > 0 ? (
                                    <div className="flex items-center gap-1">
                                      <select
                                        value={linkTargetByKey[key] ?? ""}
                                        aria-label={`Link ${person.displayName} to existing member`}
                                        onChange={(e) =>
                                          setLinkTargetByKey((prev) => ({
                                            ...prev,
                                            [key]: e.target.value,
                                          }))
                                        }
                                        className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                                      >
                                        <option value="">
                                          Link to member…
                                        </option>
                                        {teamMembers.map((member) => (
                                          <option
                                            key={member.userId}
                                            value={member.userId}
                                          >
                                            {member.displayName} (@
                                            {member.handle})
                                          </option>
                                        ))}
                                      </select>
                                      {linkTargetByKey[key] ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          disabled={rowBusy}
                                          onClick={() => {
                                            void handleLinkOrConfirm(
                                              person,
                                              linkTargetByKey[key]!,
                                            );
                                          }}
                                        >
                                          Link
                                        </Button>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {secondaryIdentities.length > 0 ? (
                      <details className="rounded-lg border border-border bg-background/60 p-3 text-xs">
                        <summary className="cursor-pointer font-medium text-muted-foreground">
                          Bots, deactivated, and external Slack accounts (
                          {secondaryIdentities.length})
                        </summary>
                        <ul className="mt-2 space-y-1 text-muted-foreground">
                          {secondaryIdentities.map((sec) => (
                            <li
                              key={`${sec.slackTeamId}:${sec.slackUserId}`}
                              className="flex items-center justify-between"
                            >
                              <span>
                                {sec.displayName} (@{sec.slackUsername})
                              </span>
                              <span>
                                {sec.isBot
                                  ? "Bot"
                                  : sec.isExternal
                                    ? "External"
                                    : "Deactivated"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
