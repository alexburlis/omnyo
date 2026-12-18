import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  experimental_Icon as Icon,
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { experimental_errorMessage } from "@omnyo/plugin-sdk";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import { Textarea } from "@omnyo/shared-ui/textarea";
import { z } from "zod";
import { LOCAL_OWNER } from "../access-contract";
import type { CanvasRpcContract } from "../contract";
import { itemRealtimeChannel, itemSchema, type CanvasItem } from "../lib/item-contract";
import { useCanvasAccessState, useCanvasRpc } from "./access-data";
import { HtmlFrame } from "./html-frame";
import { PersonAvatar } from "./share";
import type { RosterPerson } from "./share-model";
import { ItemUnavailable, ViewOnlyBanner } from "./view-only";

export type ItemPermission = "view" | "comment" | "edit";

export interface ItemMember {
  userId: string;
  level: ItemPermission;
}

const teamRosterResponseSchema = z.object({
  members: z.array(
    z.object({
      userId: z.string().min(1),
      displayName: z.string(),
      handle: z.string(),
      avatarUrl: z.string().nullable().optional(),
      role: z.enum(["owner", "admin", "member"]).default("member"),
    }),
  ),
});

const itemChangePayloadSchema = z.object({
  itemId: z.string(),
  item: itemSchema.nullable(),
});

const SLOW_STATUS_DELAY_MS = 150;

const PERMISSION_LABELS: Record<CanvasItem["level"], string> = {
  owner: "Owner",
  edit: "Can edit",
  comment: "Can comment",
  view: "Can view",
};

const NODE_KIND_LABELS: Record<CanvasItem["node"]["kind"], string> = {
  note: "Note",
  image: "Image",
  video: "Video",
  file: "File",
  decision: "Decision",
  status: "Status",
  code: "Code",
  html: "Visual",
  link: "Link",
};

const TONE_BADGE_CLASS: Record<CanvasItem["node"]["tone"], string> = {
  neutral: "border-border bg-secondary text-secondary-foreground",
  positive: "border-success/40 bg-success/10 text-success-foreground",
  warning: "border-warning/40 bg-warning/10 text-warning-text",
  negative: "border-destructive/40 bg-destructive/10 text-destructive-text",
  info: "border-accent/40 bg-accent/10 text-accent-ink",
};

const rpcErrorMetadataSchema = z.object({
  status: z.number().optional(),
  code: z.union([z.string(), z.number()]).optional(),
  name: z.string().optional(),
  message: z.string().optional(),
});

const AMBIGUOUS_ERROR_PATTERN =
  /timeout|timed out|abort|network|failed to fetch|load failed|etimedout|econnreset|\b(?:408|502|503|504)\b/i;

export function isAmbiguousRpcError(
  error: Error | z.infer<typeof rpcErrorMetadataSchema> | null,
): boolean {
  if (error === null) return false;

  if (error instanceof Error) {
    if (error.name === "AbortError") return true;

    return AMBIGUOUS_ERROR_PATTERN.test(error.message);
  }

  if (
    error.status === 408 ||
    error.status === 502 ||
    error.status === 503 ||
    error.status === 504
  ) {
    return true;
  }

  if (error.name === "AbortError") return true;

  const code = String(error.code ?? "").toUpperCase();

  if (code === "ETIMEDOUT" || code === "ECONNRESET" || code === "ABORT_ERR" || code === "TIMEOUT") {
    return true;
  }

  return error.message ? AMBIGUOUS_ERROR_PATTERN.test(error.message) : false;
}

function sameItemMembers(left: readonly ItemMember[], right: readonly ItemMember[]): boolean {
  if (left.length !== right.length) return false;
  const byId = new Map(left.map((entry) => [entry.userId, entry.level]));

  return right.every((entry) => byId.get(entry.userId) === entry.level);
}

function safeHttpsHref(href: string | null): string | null {
  if (!href) return null;

  try {
    const url = new URL(href);

    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function ItemPermissionSelect({
  value,
  onChange,
  label,
  disabled,
  className = "h-8 w-32",
}: {
  value: ItemPermission;
  onChange: (value: ItemPermission) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next === "view" || next === "comment" || next === "edit") onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="view">Can view</SelectItem>
        <SelectItem value="comment">Can comment</SelectItem>
        <SelectItem value="edit">Can edit</SelectItem>
      </SelectContent>
    </Select>
  );
}

function ItemSharePopoverBody({
  boardThreadId,
  nodeId,
  nodeTitle,
  rosterFromAccess,
  ownerUserId,
}: {
  boardThreadId: string;
  nodeId: string;
  nodeTitle?: string | null;
  rosterFromAccess: readonly RosterPerson[] | null;
  ownerUserId: string;
}) {
  const rpc = useCanvasRpc();
  const [itemId, setItemId] = useState<string | null>(null);
  const [members, setMembers] = useState<ItemMember[]>([]);
  const [fetchedRoster, setFetchedRoster] = useState<RosterPerson[] | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [savingState, setSavingState] = useState<"idle" | "saving" | "checking">("idle");
  const [slowStatus, setSlowStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedLevel, setSelectedLevel] = useState<ItemPermission>("view");
  const mountedRef = useRef(true);
  const membersRef = useRef<ItemMember[]>([]);

  membersRef.current = members;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAccess = useCallback(async () => {
    setLoadState("loading");
    setError(null);
    setSlowStatus(false);

    const slowTimer = window.setTimeout(() => {
      if (mountedRef.current) setSlowStatus(true);
    }, SLOW_STATUS_DELAY_MS);

    try {
      const access = await rpc.call("item.access.get", {
        threadId: boardThreadId,
        nodeId,
      });

      if (!mountedRef.current) return;
      setItemId(access.itemId);
      setMembers(access.members);
      setLoadState("ready");
      setError(null);
    } catch (caught) {
      if (!mountedRef.current) return;
      setLoadState("error");
      setError(experimental_errorMessage(caught));
    } finally {
      window.clearTimeout(slowTimer);

      if (mountedRef.current) setSlowStatus(false);
    }
  }, [boardThreadId, nodeId, rpc]);

  useEffect(() => {
    void loadAccess();
  }, [loadAccess]);

  useEffect(() => {
    if (rosterFromAccess !== null && rosterFromAccess.length > 0) return;
    const controller = new AbortController();

    void fetch("/api/v1/team/members", {
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return null;

        return teamRosterResponseSchema.safeParse(await response.json());
      })
      .then((parsed) => {
        if (!mountedRef.current || !parsed?.success) return;
        setFetchedRoster(
          parsed.data.members
            .filter((entry) => entry.role !== "owner")
            .map((entry) => ({
              userId: entry.userId,
              displayName: entry.displayName,
              handle: entry.handle,
              avatarUrl: entry.avatarUrl ?? null,
              role: entry.role,
            })),
        );
      })
      .catch(() => {});

    return () => controller.abort();
  }, [rosterFromAccess]);

  const roster = useMemo(() => {
    const source = rosterFromAccess ?? fetchedRoster ?? [];

    return source.filter(
      (person) => person.userId !== LOCAL_OWNER && person.userId !== ownerUserId,
    );
  }, [fetchedRoster, ownerUserId, rosterFromAccess]);

  const rosterById = useMemo(
    () => new Map(roster.map((person) => [person.userId, person])),
    [roster],
  );

  const availableTeammates = useMemo(() => {
    const granted = new Set(members.map((member) => member.userId));

    return roster.filter((person) => !granted.has(person.userId));
  }, [members, roster]);

  const effectiveSelectedUserId = useMemo(() => {
    if (availableTeammates.some((person) => person.userId === selectedUserId)) {
      return selectedUserId;
    }

    return availableTeammates[0]?.userId ?? "";
  }, [availableTeammates, selectedUserId]);

  const commitMembers = useCallback(
    async (nextMembers: ItemMember[], previousMembers: ItemMember[]) => {
      if (itemId === null) return;
      setMembers(nextMembers);
      setError(null);
      setSavingState("saving");
      setSlowStatus(false);

      const slowTimer = window.setTimeout(() => {
        if (mountedRef.current) setSlowStatus(true);
      }, SLOW_STATUS_DELAY_MS);

      try {
        const updated = await rpc.call("item.access.set", {
          itemId,
          members: nextMembers,
        });

        if (!mountedRef.current) return;
        setMembers(updated.members);
        setSavingState("idle");
      } catch (caught) {
        if (!mountedRef.current) return;
        window.clearTimeout(slowTimer);
        setSlowStatus(false);

        const parsedError =
          caught instanceof Error
            ? caught
            : (rpcErrorMetadataSchema.safeParse(caught).data ?? null);

        if (isAmbiguousRpcError(parsedError)) {
          setSavingState("checking");

          try {
            const reconciled = await rpc.call("item.access.get", {
              threadId: boardThreadId,
              nodeId,
            });

            if (!mountedRef.current) return;
            setItemId(reconciled.itemId);
            setMembers(reconciled.members);

            if (!sameItemMembers(reconciled.members, nextMembers)) {
              setError("Couldn't confirm item share update; showing current access.");
            } else {
              setError(null);
            }
          } catch (reconcileError) {
            if (!mountedRef.current) return;
            setMembers(previousMembers);
            setError(experimental_errorMessage(reconcileError));
          } finally {
            if (mountedRef.current) setSavingState("idle");
          }

          return;
        }

        setMembers(previousMembers);
        setError(experimental_errorMessage(caught));
        setSavingState("idle");
      } finally {
        window.clearTimeout(slowTimer);

        if (mountedRef.current) setSlowStatus(false);
      }
    },
    [boardThreadId, itemId, nodeId, rpc],
  );

  const checking =
    savingState === "checking" ||
    ((loadState === "loading" || savingState === "saving") && slowStatus);

  const busy = loadState === "loading" || savingState !== "idle";

  const handleAdd = () => {
    if (!effectiveSelectedUserId || itemId === null || busy) return;
    const previous = membersRef.current;

    const next: ItemMember[] = [
      ...previous,
      { userId: effectiveSelectedUserId, level: selectedLevel },
    ];

    void commitMembers(next, previous);
  };

  const handleLevelChange = (userId: string, level: ItemPermission) => {
    if (itemId === null || busy) return;
    const previous = membersRef.current;
    const next = previous.map((entry) => (entry.userId === userId ? { ...entry, level } : entry));
    void commitMembers(next, previous);
  };

  const handleRemove = (userId: string) => {
    if (itemId === null || busy) return;
    const previous = membersRef.current;
    const next = previous.filter((entry) => entry.userId !== userId);
    void commitMembers(next, previous);
  };

  return (
    <div className="grid gap-3">
      <div className="space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            {nodeTitle ? `Share “${nodeTitle}”` : "Share item"}
          </h3>
          {checking ? (
            <span
              role="status"
              className="inline-flex items-center gap-1 text-xs text-subtle-foreground"
            >
              <Icon name="Spinner" className="size-3 animate-spin" aria-hidden />
              Checking status
            </span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          Share this item directly without exposing the rest of the board.
        </p>
      </div>

      {error ? (
        loadState === "error" ? (
          <LoadError
            title="Couldn't load item access"
            message={error}
            onRetry={() => void loadAccess()}
          />
        ) : (
          <p role="alert" className="text-xs text-destructive-text">
            {error}
          </p>
        )
      ) : null}

      {loadState === "loading" && itemId === null && members.length === 0 ? (
        <CanvasLoadingSkeleton label="item access" variant="form" />
      ) : null}
      {itemId !== null && availableTeammates.length > 0 ? (
        <div className="flex items-center gap-2">
          <Select value={effectiveSelectedUserId} disabled={busy} onValueChange={setSelectedUserId}>
            <SelectTrigger aria-label="Teammate" className="h-8 min-w-0 flex-1">
              <SelectValue placeholder="Choose teammate" />
            </SelectTrigger>
            <SelectContent>
              {availableTeammates.map((person) => (
                <SelectItem key={person.userId} value={person.userId}>
                  {person.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ItemPermissionSelect
            value={selectedLevel}
            onChange={setSelectedLevel}
            label="Permission level"
            disabled={busy}
            className="h-8 w-28 shrink-0"
          />
          <Button
            type="button"
            size="sm"
            disabled={busy || !effectiveSelectedUserId}
            onClick={handleAdd}
          >
            Add
          </Button>
        </div>
      ) : null}

      {loadState === "ready" && members.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {roster.length === 0
            ? "No teammates in this workspace yet."
            : "Only you can see this item."}
        </p>
      ) : null}

      {members.length > 0 ? (
        <ul className="grid max-h-56 gap-2 overflow-y-auto" aria-label="Shared with">
          {members.map((member) => {
            const person = rosterById.get(member.userId);
            const label = person?.displayName ?? member.userId;

            return (
              <li key={member.userId} className="flex items-center gap-2">
                <PersonAvatar name={label} url={person?.avatarUrl ?? null} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{label}</div>
                  {person?.handle ? (
                    <div className="truncate text-xs text-muted-foreground">@{person.handle}</div>
                  ) : null}
                </div>
                <ItemPermissionSelect
                  value={member.level}
                  onChange={(level) => handleLevelChange(member.userId, level)}
                  label={`Permission for ${label}`}
                  disabled={busy}
                  className="h-8 w-28 shrink-0"
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 text-muted-foreground"
                  aria-label={`Remove ${label}`}
                  disabled={busy}
                  onClick={() => handleRemove(member.userId)}
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function ItemShareButton({
  boardThreadId,
  nodeId,
  nodeTitle,
  disabled = false,
  variant = "inspector",
}: {
  boardThreadId: string;
  nodeId: string;
  nodeTitle?: string | null;
  disabled?: boolean;
  variant?: "inspector" | "toolbar";
}) {
  const accessState = useCanvasAccessState();
  const canShare = accessState === null || accessState.access?.level === "owner";
  const [open, setOpen] = useState(false);

  if (!canShare) return null;

  const rosterFromAccess = accessState?.access?.roster ?? null;
  const ownerUserId = accessState?.access?.ownerUserId ?? LOCAL_OWNER;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {variant === "toolbar" ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            className="h-6 gap-1 px-2 text-2xs"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon name="Share2" className="size-3" aria-hidden />
            Share item
          </Button>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={disabled}>
            <Icon name="Share2" className="size-3.5" aria-hidden />
            Share item
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        hideWhenDetached
        className="w-80 max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) space-y-3 overflow-y-auto p-4"
        mobileTitle="Share item"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {open ? (
          <ItemSharePopoverBody
            boardThreadId={boardThreadId}
            nodeId={nodeId}
            nodeTitle={nodeTitle}
            rosterFromAccess={rosterFromAccess}
            ownerUserId={ownerUserId}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function StandaloneItemContent({ item }: { item: CanvasItem }) {
  const pluginId = experimental_usePluginId();
  const { node } = item;
  const safeHref = safeHttpsHref(node.href);

  const assetSrc = node.assetId
    ? `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/asset?id=${encodeURIComponent(node.assetId)}`
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className={TONE_BADGE_CLASS[node.tone]}>
          {NODE_KIND_LABELS[node.kind]}
        </Badge>
        <Badge variant="secondary">{PERMISSION_LABELS[item.level]}</Badge>
        {node.state ? (
          <Badge variant="outline" className="capitalize">
            {node.state}
          </Badge>
        ) : null}
      </div>

      {node.title ? <h1 className="text-lg font-semibold text-foreground">{node.title}</h1> : null}

      {node.kind === "code" ? (
        <pre className="overflow-x-auto rounded-lg border border-border bg-surface-recessed p-3 text-xs text-foreground">
          <code>{node.body ?? ""}</code>
        </pre>
      ) : node.kind === "html" && node.html ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <HtmlFrame
            html={node.html}
            title={node.title ?? "Shared item visual"}
            canvasNavigation={false}
          />
        </div>
      ) : node.kind === "image" && assetSrc ? (
        <img
          src={assetSrc}
          alt={node.title ?? "Shared item image"}
          className="max-h-96 rounded-lg border border-border object-contain"
        />
      ) : node.kind === "video" && assetSrc ? (
        <video
          controls
          src={assetSrc}
          aria-label={node.title ?? "Shared item video"}
          className="max-h-96 w-full rounded-lg border border-border"
        />
      ) : null}

      {node.kind !== "code" && node.body ? (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{node.body}</p>
      ) : null}

      {safeHref ? (
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-accent-ink hover:underline"
        >
          <span>{safeHref}</span>
          <Icon name="ExternalLink" className="size-3.5" aria-hidden />
        </a>
      ) : null}

      {node.kind === "decision" && node.options.length > 0 ? (
        <ul className="space-y-1.5" aria-label="Options">
          {node.options.map((option) => {
            const recommended = node.recommended === option;

            return (
              <li
                key={option}
                className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm"
              >
                <span>{option}</span>
                {recommended ? <Badge variant="secondary">Recommended</Badge> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {node.progress !== null ? (
        <div className="text-xs text-muted-foreground">
          Progress: {Math.round(node.progress * 100)}%
        </div>
      ) : null}
    </div>
  );
}

export function StandaloneItemView({
  itemId,
  onBack,
  initialItem = null,
}: {
  itemId: string;
  onBack?: () => void;
  initialItem?: CanvasItem | null;
}) {
  const rpc = useRpc<CanvasRpcContract>();
  const [item, setItem] = useState<CanvasItem | null>(initialItem);

  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">(
    initialItem ? "ready" : "loading",
  );

  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [bodyDraft, setBodyDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [commentDraft, setCommentDraft] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncDraftsFromItem = useCallback((loaded: CanvasItem) => {
    setTitleDraft(loaded.node.title ?? "");
    setBodyDraft(loaded.node.body ?? "");
  }, []);

  const initialItemRef = useRef(initialItem);
  initialItemRef.current = initialItem;

  const fetchItem = useCallback(async () => {
    if (!initialItemRef.current) setStatus("loading");
    setError(null);

    try {
      const loaded = await rpc.call("item.get", { itemId });

      if (!mountedRef.current) return;
      setItem(loaded);
      syncDraftsFromItem(loaded);
      setStatus("ready");
    } catch {
      if (!mountedRef.current) return;
      setItem(null);
      setStatus("unavailable");
    }
  }, [itemId, rpc, syncDraftsFromItem]);

  useEffect(() => {
    const seed = initialItemRef.current;

    if (seed && seed.itemId === itemId) {
      setItem(seed);
      syncDraftsFromItem(seed);
      setStatus("ready");
    }

    void fetchItem();
  }, [fetchItem, itemId, syncDraftsFromItem]);

  useRealtime(itemRealtimeChannel, (payload) => {
    const parsed = itemChangePayloadSchema.safeParse(payload);

    if (!parsed.success || parsed.data.itemId !== itemId) return;

    if (parsed.data.item === null) {
      setItem(null);
      setStatus("unavailable");

      return;
    }

    setItem(parsed.data.item);
    syncDraftsFromItem(parsed.data.item);
    setStatus("ready");
  });

  if (status === "unavailable") {
    return <ItemUnavailable onBack={onBack} />;
  }

  if (status === "loading" || item === null) {
    return (
      <div className="mx-auto w-full max-w-2xl p-6">
        <CanvasLoadingSkeleton label="shared item" variant="card" />
      </div>
    );
  }

  const canEdit = item.level === "edit" || item.level === "owner";
  const canComment = item.level === "comment" || canEdit;

  const handleSaveEdit = async (event: FormEvent) => {
    event.preventDefault();

    if (!canEdit || savingEdit) return;
    const trimmedTitle = titleDraft.trim();

    if (!trimmedTitle) {
      setError("Title cannot be empty.");

      return;
    }

    const previous = item;

    const optimistic: CanvasItem = {
      ...item,
      node: {
        ...item.node,
        title: trimmedTitle,
        body: bodyDraft,
      },
    };

    setSavingEdit(true);
    setError(null);
    setChecking(false);
    setItem(optimistic);

    try {
      const updated = await rpc.call("item.edit", {
        itemId: item.itemId,
        expectedVersion: previous.version,
        fields: {
          title: trimmedTitle,
          body: bodyDraft,
        },
      });

      if (!mountedRef.current) return;
      setItem(updated);
      syncDraftsFromItem(updated);
      setEditing(false);
    } catch (caught) {
      if (!mountedRef.current) return;

      const parsedEditError =
        caught instanceof Error ? caught : (rpcErrorMetadataSchema.safeParse(caught).data ?? null);

      if (isAmbiguousRpcError(parsedEditError)) {
        setChecking(true);

        try {
          const latest = await rpc.call("item.get", { itemId: item.itemId });

          if (!mountedRef.current) return;
          setItem(latest);
          syncDraftsFromItem(latest);
          setEditing(false);
        } catch (reconcileError) {
          if (!mountedRef.current) return;
          setItem(previous);
          syncDraftsFromItem(previous);
          setError(experimental_errorMessage(reconcileError));
        } finally {
          if (mountedRef.current) setChecking(false);
        }
      } else {
        setItem(previous);
        syncDraftsFromItem(previous);
        setError(experimental_errorMessage(caught));
      }
    } finally {
      if (mountedRef.current) setSavingEdit(false);
    }
  };

  const handlePostComment = async (event: FormEvent) => {
    event.preventDefault();

    if (!canComment || postingComment) return;
    const trimmed = commentDraft.trim();

    if (!trimmed) return;

    const previous = item;

    const optimisticComment = {
      id: `pending-${Date.now()}`,
      userId: "you",
      body: trimmed,
      createdAt: Date.now(),
    };

    setPostingComment(true);
    setError(null);
    setChecking(false);
    setCommentDraft("");
    setItem({
      ...item,
      comments: [...item.comments, optimisticComment],
    });

    try {
      const updated = await rpc.call("item.comment", {
        itemId: item.itemId,
        body: trimmed,
      });

      if (!mountedRef.current) return;
      setItem(updated);
    } catch (caught) {
      if (!mountedRef.current) return;

      const parsedCommentError =
        caught instanceof Error ? caught : (rpcErrorMetadataSchema.safeParse(caught).data ?? null);

      if (isAmbiguousRpcError(parsedCommentError)) {
        setChecking(true);

        try {
          const latest = await rpc.call("item.get", { itemId: item.itemId });

          if (!mountedRef.current) return;
          setItem(latest);
        } catch (reconcileError) {
          if (!mountedRef.current) return;
          setItem(previous);
          setCommentDraft(trimmed);
          setError(experimental_errorMessage(reconcileError));
        } finally {
          if (mountedRef.current) setChecking(false);
        }
      } else {
        setItem(previous);
        setCommentDraft(trimmed);
        setError(experimental_errorMessage(caught));
      }
    } finally {
      if (mountedRef.current) setPostingComment(false);
    }
  };

  return (
    <article className="mx-auto flex h-full w-full max-w-2xl flex-col gap-5 overflow-y-auto p-6">
      {item.level === "view" ? <ViewOnlyBanner ownerName="the item owner" /> : null}

      <div className="flex items-center justify-between gap-2">
        {onBack ? (
          <Button type="button" size="sm" variant="ghost" onClick={onBack}>
            <Icon name="ArrowLeft" className="size-3.5" aria-hidden />
            Shared items
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          {checking ? (
            <span
              role="status"
              className="inline-flex items-center gap-1 text-xs text-subtle-foreground"
            >
              <Icon name="Spinner" className="size-3 animate-spin" aria-hidden />
              Checking status
            </span>
          ) : null}
          {canEdit && !editing ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                syncDraftsFromItem(item);
                setEditing(true);
              }}
            >
              Edit item
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      ) : null}

      {editing && canEdit ? (
        <form onSubmit={(event) => void handleSaveEdit(event)} className="space-y-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-subtle-foreground">Title</span>
            <Input
              aria-label="Title"
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              disabled={savingEdit}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-subtle-foreground">Body</span>
            <Textarea
              aria-label="Body"
              rows={5}
              value={bodyDraft}
              onChange={(event) => setBodyDraft(event.target.value)}
              disabled={savingEdit}
            />
          </label>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={savingEdit}>
              Save changes
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={savingEdit}
              onClick={() => {
                syncDraftsFromItem(item);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <StandaloneItemContent item={item} />
      )}

      {item.comments.length > 0 || canComment ? (
        <section aria-label="Comments" className="space-y-3 border-t border-border pt-4">
          <h2 className="text-sm font-semibold">Comments</h2>
          {item.comments.length === 0 ? (
            <p className="text-xs text-muted-foreground">No comments yet.</p>
          ) : (
            <ul className="space-y-2">
              {item.comments.map((comment) => (
                <li
                  key={comment.id}
                  className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{comment.userId}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-foreground">{comment.body}</p>
                </li>
              ))}
            </ul>
          )}

          {canComment ? (
            <form onSubmit={(event) => void handlePostComment(event)} className="space-y-2">
              <Textarea
                aria-label="Add comment"
                rows={2}
                placeholder="Add a comment..."
                value={commentDraft}
                onChange={(event) => setCommentDraft(event.target.value)}
                disabled={postingComment}
              />
              <Button
                type="submit"
                size="sm"
                disabled={postingComment || commentDraft.trim().length === 0}
              >
                Post comment
              </Button>
            </form>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}

export function StandaloneItemsPanel({ initialItemId }: { initialItemId?: string }) {
  const rpc = useRpc<CanvasRpcContract>();
  const [items, setItems] = useState<CanvasItem[] | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialItemId ?? null);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setError(null);

    try {
      const loaded = await rpc.call("item.list", {});
      setItems(loaded);
    } catch (caught) {
      setError(experimental_errorMessage(caught));
    }
  }, [rpc]);

  useEffect(() => {
    if (initialItemId) return;
    void loadList();
  }, [initialItemId, loadList]);

  useRealtime(itemRealtimeChannel, (payload) => {
    const parsed = itemChangePayloadSchema.safeParse(payload);

    if (!parsed.success) return;
    setItems((current) => {
      if (!current) return current;

      if (parsed.data.item === null) {
        return current.filter((entry) => entry.itemId !== parsed.data.itemId);
      }

      const exists = current.some((entry) => entry.itemId === parsed.data.itemId);

      return exists
        ? current.map((entry) => (entry.itemId === parsed.data.itemId ? parsed.data.item! : entry))
        : [parsed.data.item!, ...current];
    });
  });

  if (selectedItemId !== null) {
    const selected = items?.find((entry) => entry.itemId === selectedItemId) ?? null;

    return (
      <StandaloneItemView
        itemId={selectedItemId}
        initialItem={selected}
        onBack={
          initialItemId
            ? undefined
            : () => {
                setSelectedItemId(null);
                void loadList();
              }
        }
      />
    );
  }

  return (
    <section className="mx-auto flex h-full w-full max-w-2xl flex-col gap-4 overflow-y-auto p-6">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">Shared items</h1>
        <p className="text-xs text-muted-foreground">Items shared directly with you.</p>
      </div>

      {error ? (
        <LoadError
          title="Couldn't load shared items"
          message={error}
          onRetry={() => void loadList()}
        />
      ) : null}

      {items === null ? (
        error ? null : (
          <CanvasLoadingSkeleton label="shared items" variant="list" />
        )
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No items have been shared with you.</p>
      ) : (
        <ul className="space-y-2" aria-label="Shared items list">
          {items.map((item) => (
            <li key={item.itemId}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-state-hover"
                onClick={() => setSelectedItemId(item.itemId)}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate text-sm font-medium text-foreground">
                    {item.node.title ?? NODE_KIND_LABELS[item.node.kind]}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {NODE_KIND_LABELS[item.node.kind]}
                    {item.comments.length > 0 ? ` · ${item.comments.length} comments` : ""}
                  </div>
                </div>
                <Badge variant="secondary">{PERMISSION_LABELS[item.level]}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
