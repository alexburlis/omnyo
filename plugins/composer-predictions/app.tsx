import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { Button } from "@omnyo/shared-ui/button";
import { COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  definePluginApp,
  experimental_useThreadWork,
  experimental_useThreadBootstrapData,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type ExperimentalComposerSuggestion,
  type ExperimentalPluginPaletteItem,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import {
  AUTO_CODEX_PREDICTION_MODEL,
  DEFAULT_CODEX_PREDICTION_MODEL,
  predictionConfigChangedSchema,
  predictionModelSchema,
  predictionSchema,
  type PredictionConfigState,
  type PredictionState,
  type rpcContract,
} from "./contract";

const OMISSION_NOT_RECORDED =
  "This prediction did not record why it omitted a reply.";

const knownPredictions = new Map<string, PredictionState>();

const predictionListeners = new Set<() => void>();

const offeredThreads = new Set<string>();

const requestingThreads = new Set<string>();

function setRequesting(threadId: string, requesting: boolean) {
  if (requestingThreads.has(threadId) === requesting) return;

  if (requesting) requestingThreads.add(threadId);
  else requestingThreads.delete(threadId);

  for (const listener of predictionListeners) listener();
}

const forceHandlers = new Map<string, Set<() => void>>();

function setRequestOffered(threadId: string, offered: boolean) {
  if (offeredThreads.has(threadId) === offered) return;

  if (offered) offeredThreads.add(threadId);
  else offeredThreads.delete(threadId);

  for (const listener of predictionListeners) listener();
}

const suggestingThreads = new Set<string>();

function setSuggesting(threadId: string, suggesting: boolean) {
  if (suggestingThreads.has(threadId) === suggesting) return;

  if (suggesting) suggestingThreads.add(threadId);
  else suggestingThreads.delete(threadId);

  for (const listener of predictionListeners) listener();
}

function handleForce(threadId: string, handler: () => void) {
  const handlers = forceHandlers.get(threadId) ?? new Set();
  handlers.add(handler);
  forceHandlers.set(threadId, handlers);

  return () => {
    handlers.delete(handler);

    if (handlers.size === 0) forceHandlers.delete(threadId);
  };
}

function forceSuggestion(threadId: string) {
  const [handler] = forceHandlers.get(threadId) ?? [];

  if (handler === undefined) toast.error("Open the chat to suggest a reply.");
  else handler();
}

function samePrediction(left: PredictionState, right: PredictionState) {
  return (
    left.generation === right.generation &&
    left.basis === right.basis &&
    left.status === right.status &&
    left.sameChat === right.sameChat &&
    left.forced === right.forced &&
    left.text === right.text &&
    left.noSuggestionReason === right.noSuggestionReason &&
    left.message === right.message &&
    left.archiveReadiness?.kind === right.archiveReadiness?.kind &&
    left.archiveReadiness?.owner === right.archiveReadiness?.owner &&
    left.archiveReadiness?.ask === right.archiveReadiness?.ask &&
    left.archiveReadiness?.recap === right.archiveReadiness?.recap &&
    left.archiveReadiness?.ready === right.archiveReadiness?.ready &&
    left.archiveReadiness?.reason === right.archiveReadiness?.reason &&
    left.archiveReadiness?.waitingOn === right.archiveReadiness?.waitingOn
  );
}

function rememberPrediction(next: PredictionState) {
  const current = knownPredictions.get(next.threadId);

  if (
    current !== undefined &&
    (current.generation > next.generation ||
      (current.generation === next.generation &&
        current.status !== "idle" &&
        current.status !== "predicting" &&
        (next.status === "idle" || next.status === "predicting")) ||
      samePrediction(current, next))
  )
    return;
  knownPredictions.set(next.threadId, next);

  for (const listener of predictionListeners) listener();
}

function rememberPayload(payload: unknown) {
  const event = predictionSchema.safeParse(payload);

  if (event.success) rememberPrediction(event.data);

  return event.success;
}

function subscribePredictions(listener: () => void) {
  predictionListeners.add(listener);

  return () => {
    predictionListeners.delete(listener);
  };
}

function reportFailure() {
  console.warn("Composer prediction could not reach Omnyo.");
}

function usePrediction(threadId: string) {
  const bootstrap = experimental_useThreadBootstrapData(threadId, "state");

  const bootstrapResult =
    bootstrap.status === "ready" ? bootstrap.result : null;

  const bootstrapped = useMemo(() => {
    const parsed = predictionSchema.safeParse(bootstrapResult);

    return parsed.success && parsed.data.threadId === threadId
      ? parsed.data
      : null;
  }, [bootstrapResult, threadId]);

  const stored = useSyncExternalStore(
    subscribePredictions,
    () => knownPredictions.get(threadId) ?? null,
  );

  useEffect(() => {
    if (bootstrapped !== null) rememberPrediction(bootstrapped);
  }, [bootstrapped]);

  const state =
    bootstrapped !== null &&
    (stored === null || bootstrapped.generation > stored.generation)
      ? bootstrapped
      : stored;

  return { state, bootstrapSettled: bootstrap.status !== "pending" };
}

type WorkSummary = NonNullable<PluginSidebarThread["experimental_work"]>;

function ThreadPrediction({
  threadId,
  work,
}: {
  threadId: string;
  work: WorkSummary | null;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const composer = useComposer();
  const { state, bootstrapSettled } = usePrediction(threadId);
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  const hasConnected = useRef(connection === "connected");

  const incomplete =
    state === null || state.status === "idle" || state.status === "predicting";

  const reconciled = useRef(false);

  useRealtime("predictions-changed", rememberPayload);

  useEffect(() => {
    if (!incomplete) {
      reconciled.current = true;

      return;
    }

    if (reconciled.current) return;

    const read = () => {
      reconciled.current = true;
      void rpc
        .call("state", { threadId })
        .then(rememberPrediction, reportFailure);
    };

    const timer = bootstrapSettled ? null : setTimeout(read, 1500);

    if (bootstrapSettled) read();

    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [bootstrapSettled, incomplete, rpc, threadId]);

  useEffect(() => {
    const reconnected =
      (hasConnected.current || incomplete) &&
      previousConnection.current !== "connected" &&
      connection === "connected";

    previousConnection.current = connection;

    if (connection === "connected") hasConnected.current = true;

    if (!reconnected) return;
    void rpc
      .call("state", { threadId })
      .then(rememberPrediction, reportFailure);
  }, [connection, incomplete, rpc, threadId]);

  useEffect(
    () =>
      composer.onSubmitted(() => {
        const submitted = knownPredictions.get(threadId);

        if (submitted === undefined) return;
        rememberPrediction(withoutSuggestion(submitted, "idle"));
      }),
    [composer, threadId],
  );

  const [forcing, setForcing] = useState(false);
  const latestForce = useRef(0);

  const settle = useCallback(
    (method: "cancel" | "dismiss") => {
      latestForce.current += 1;
      setForcing(false);
      setRequesting(threadId, false);

      if (state === null) return;
      rememberPrediction(
        withoutSuggestion(state, method === "cancel" ? "idle" : "none"),
      );
      void rpc
        .call(method, { threadId, generation: state.generation })
        .then(rememberPrediction, reportFailure);
    },
    [rpc, state, threadId],
  );

  const force = useCallback(() => {
    if (
      requestingThreads.has(threadId) ||
      knownPredictions.get(threadId)?.status === "predicting"
    )
      return;
    setRequesting(threadId, true);
    latestForce.current += 1;
    const attempt = latestForce.current;
    setForcing(true);
    void rpc.call("request", { threadId, force: true }).then(
      (next) => {
        rememberPrediction(next);

        if (latestForce.current !== attempt) return;
        setForcing(false);
        setRequesting(threadId, false);

        if (next.status === "idle" && next.message !== null)
          toast.error(next.message);
      },
      () => {
        if (latestForce.current !== attempt) return;
        setForcing(false);
        setRequesting(threadId, false);
        toast.error("Couldn’t request a suggested reply.");
      },
    );
  }, [rpc, threadId]);

  const retry = useCallback(() => {
    if (state?.forced === true) return force();
    void rpc
      .call("request", { threadId })
      .then(rememberPrediction, reportFailure);
  }, [force, rpc, state?.forced, threadId]);

  useEffect(() => handleForce(threadId, force), [force, threadId]);

  useEffect(() => () => setRequesting(threadId, false), [threadId]);

  const available = !composer.isRunning && !composer.isSubmitting;

  const currentPrediction =
    (state?.status === "ready" ||
      (state?.status === "none" && state.noSuggestionReason !== null)) &&
    work !== null &&
    state.basis === work.basis &&
    work.requiredInput.length === 0
      ? state
      : null;

  const hasText = Boolean(currentPrediction?.text?.trim());

  const ownedWork =
    work !== null && (work.activity.length > 0 || work.waits.length > 0);

  const currentText =
    hasText && (currentPrediction?.forced === true || !ownedWork)
      ? (currentPrediction?.text ?? null)
      : null;

  const status = state?.status ?? null;
  const message = state?.message ?? null;

  const omissionReason =
    currentPrediction !== null &&
    !hasText &&
    (currentPrediction.forced === true ||
      (work?.primary.label !== "external" &&
        work?.primary.label !== "ready-to-archive"))
      ? (currentPrediction.noSuggestionReason ?? OMISSION_NOT_RECORDED)
      : null;

  const suggestion = useMemo((): ExperimentalComposerSuggestion | null => {
    if (!available) return null;

    if (forcing || status === "predicting")
      return { status: "loading", onDismiss: () => settle("cancel") };

    if (currentText !== null)
      return {
        status: "ready",
        text: currentText,
        onDismiss: () => settle("dismiss"),
        onRegenerate: force,
      };

    if (status === "failed")
      return {
        status: "failed",
        message: message ?? "Prediction unavailable.",
        onRetry: retry,
        onDismiss: () => settle("dismiss"),
      };

    if (omissionReason !== null)
      return {
        status: "none",
        reason: omissionReason,
        onRequest: force,
        onDismiss: () => settle("dismiss"),
      };

    return null;
  }, [
    available,
    currentText,
    force,
    forcing,
    message,
    omissionReason,
    retry,
    settle,
    status,
  ]);

  useLayoutEffect(() => {
    try {
      composer.experimental_setSuggestion(suggestion);
    } catch {
      console.warn("Reload this window to show the composer prediction.");
      composer.experimental_setSuggestion(null);
    }
  }, [composer, suggestion]);

  const suggesting = suggestion !== null && suggestion.status === "ready";

  useEffect(() => {
    setSuggesting(threadId, suggesting);

    return () => setSuggesting(threadId, false);
  }, [suggesting, threadId]);

  const requestOffered =
    available &&
    status !== null &&
    status !== "disabled" &&
    (work === null || work.requiredInput.length === 0);

  useEffect(() => {
    setRequestOffered(threadId, requestOffered);

    return () => setRequestOffered(threadId, false);
  }, [requestOffered, threadId]);

  return null;
}

function withoutSuggestion(
  state: PredictionState,
  status: "idle" | "none",
): PredictionState {
  return {
    ...state,
    generation: state.generation + 1,
    status,
    text: null,
    noSuggestionReason: null,
    message: null,
    archiveReadiness: status === "none" ? state.archiveReadiness : null,
  };
}

function PredictionBanner() {
  const composer = useComposer();

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;

  const work = experimental_useThreadWork(threadId);

  if (threadId === null) return null;

  return <ThreadPrediction key={threadId} threadId={threadId} work={work} />;
}

function SuggestReplyAction() {
  const composer = useComposer();

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;

  const offered = useSyncExternalStore(
    subscribePredictions,
    () => threadId !== null && offeredThreads.has(threadId),
  );

  const suggestionShown = useSyncExternalStore(
    subscribePredictions,
    () =>
      threadId !== null &&
      (suggestingThreads.has(threadId) ||
        requestingThreads.has(threadId) ||
        knownPredictions.get(threadId)?.status === "predicting"),
  );

  if (threadId === null || !offered || suggestionShown || !composer.isEmpty)
    return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Suggest a reply"
          className={COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => forceSuggestion(threadId)}
        >
          <Icon name="Sparkles" className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Suggest a reply</TooltipContent>
    </Tooltip>
  );
}

function PredictionSync() {
  useRealtime("predictions-changed", (payload) => {
    if (!rememberPayload(payload))
      console.warn("Composer prediction received an invalid update.");
  });
  useRealtime("config-changed", (payload) => {
    const parsed = predictionConfigChangedSchema.safeParse(payload);

    if (parsed.success && cachedConfig !== null)
      setCachedConfig({ ...cachedConfig, ...parsed.data });
  });

  return null;
}

let cachedConfig: PredictionConfigState | null = null;

let configRequest: Promise<PredictionConfigState> | null = null;

const configListeners = new Set<() => void>();

function setCachedConfig(next: PredictionConfigState) {
  cachedConfig = next;

  for (const listener of configListeners) listener();
}

function subscribeConfig(listener: () => void) {
  configListeners.add(listener);

  return () => {
    configListeners.delete(listener);
  };
}

function fetchPredictionConfig(
  rpc: ReturnType<typeof useRpc<typeof rpcContract>>,
  refresh = false,
): Promise<PredictionConfigState> {
  if (!refresh && configRequest !== null) return configRequest;

  const pending = rpc
    .call("config", { refresh })
    .then((next) => {
      setCachedConfig(next);

      return next;
    })
    .finally(() => {
      if (configRequest === pending) configRequest = null;
    });

  configRequest = pending;

  return pending;
}

function poolSummaryText(config: PredictionConfigState): string {
  const { pool, poolError } = config;

  if (pool === null)
    return poolError ?? "Account Pooler models are unavailable.";

  if (!pool.codexRoutingEnabled)
    return "Codex routing is disabled in Account Pooler.";

  const parts = [
    `Codex routing enabled · ${pool.eligibleAccountCount}/${pool.totalAccountCount} eligible`,
  ];

  const skipped: string[] = [];

  const { hasCredits, exhausted, unverifiedBalance, disabled } =
    pool.ineligibleCounts;

  if (hasCredits > 0) skipped.push(`${hasCredits} with credits`);

  if (exhausted > 0) skipped.push(`${exhausted} exhausted`);

  if (unverifiedBalance > 0)
    skipped.push(`${unverifiedBalance} unverified balance`);

  if (disabled > 0) skipped.push(`${disabled} disabled`);

  if (skipped.length > 0) parts.push(`Skipped: ${skipped.join(", ")}`);

  return parts.join(" · ");
}

function PredictionModelsSection() {
  const rpc = useRpc<typeof rpcContract>();

  const config = useSyncExternalStore(subscribeConfig, () => cachedConfig);
  const [loading, setLoading] = useState(config === null);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customModel, setCustomModel] = useState("");

  const load = useCallback(
    (refresh: boolean) => {
      if (refresh) setRefreshing(true);
      else setLoading((current) => current || cachedConfig === null);
      setError(null);
      void fetchPredictionConfig(rpc, refresh)
        .catch(() => {
          setError("Couldn’t load prediction settings.");
        })
        .finally(() => {
          setLoading(false);
          setRefreshing(false);
        });
    },
    [rpc],
  );

  useEffect(() => {
    load(false);
  }, [load]);

  const applyConfig = useCallback(
    (updates: {
      provider?: PredictionConfigState["provider"];
      codexModel?: string;
    }) => {
      setSaving(true);
      setError(null);
      void rpc
        .call("configure", updates)
        .then((next) => {
          setCachedConfig(next);
          toast.success(
            updates.provider !== undefined
              ? `Switched predictions to ${next.provider === "codex" ? "Fixed Codex" : "Same chat"}.`
              : `Prediction model set to ${next.codexModel}.`,
          );
        })
        .catch(() => {
          setError("Couldn’t save prediction setting.");
          toast.error("Couldn’t save prediction setting.");
        })
        .finally(() => {
          setSaving(false);
        });
    },
    [rpc],
  );

  const submitCustomModel = useCallback(() => {
    const parsed = predictionModelSchema.safeParse(customModel);

    if (!parsed.success) {
      setError(
        "Enter a valid model ID (letters, digits, dot, colon, dash, underscore).",
      );

      return;
    }

    setCustomModel("");
    applyConfig({ codexModel: parsed.data });
  }, [applyConfig, customModel]);

  if (loading && config === null) {
    return (
      <div className="rounded-md border border-border px-3 py-3 text-xs text-muted-foreground">
        Loading prediction provider and models…
      </div>
    );
  }

  const currentProvider = config?.provider ?? "same-chat";
  const currentModel = config?.codexModel ?? DEFAULT_CODEX_PREDICTION_MODEL;
  const poolModels = config?.pool?.models ?? [];

  return (
    <div
      className="space-y-4 rounded-md border border-border px-3 py-3"
      data-testid="prediction-models-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant={currentProvider === "codex" ? "default" : "outline"}
            disabled={saving}
            aria-pressed={currentProvider === "codex"}
            onClick={() => applyConfig({ provider: "codex" })}
          >
            Fixed Codex via Account Pooler
          </Button>
          <Button
            type="button"
            size="xs"
            variant={currentProvider === "same-chat" ? "default" : "outline"}
            disabled={saving}
            aria-pressed={currentProvider === "same-chat"}
            onClick={() => applyConfig({ provider: "same-chat" })}
          >
            Same chat
          </Button>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={refreshing || saving}
          onClick={() => load(true)}
        >
          <Icon name="RotateCcw" className="size-3.5" />
          {refreshing ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {config !== null ? (
        <p className="text-xs text-subtle-foreground">
          {poolSummaryText(config)}
        </p>
      ) : null}

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      ) : null}

      <div className="space-y-1.5">
        <button
          type="button"
          disabled={saving}
          aria-pressed={currentModel === AUTO_CODEX_PREDICTION_MODEL}
          onClick={() =>
            applyConfig({ codexModel: AUTO_CODEX_PREDICTION_MODEL })
          }
          className="flex w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-left text-xs hover:bg-accent/50 disabled:opacity-60"
        >
          <span className="min-w-0">
            <span className="block font-medium text-foreground">
              Auto (best eligible)
            </span>
            <span className="block text-subtle-foreground">
              Automatically picks a supported model from an eligible pooled
              Codex account
            </span>
          </span>
          {currentModel === AUTO_CODEX_PREDICTION_MODEL ? (
            <Icon name="Check" className="size-4 shrink-0 text-foreground" />
          ) : null}
        </button>

        {poolModels.map((model) => {
          const selected = currentModel === model.id;
          const plans = model.plans.length > 0 ? model.plans.join(", ") : null;

          return (
            <button
              key={model.id}
              type="button"
              disabled={saving}
              aria-pressed={selected}
              onClick={() => applyConfig({ codexModel: model.id })}
              className="flex w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-left text-xs hover:bg-accent/50 disabled:opacity-60"
            >
              <span className="min-w-0">
                <span className="block font-medium text-foreground">
                  {model.id}
                  {plans !== null ? (
                    <span className="ml-2 font-normal text-subtle-foreground">
                      {plans}
                    </span>
                  ) : null}
                </span>
                <span className="block text-subtle-foreground">
                  {model.eligibleAccounts > 0
                    ? `${model.eligibleAccounts} eligible`
                    : "No eligible accounts"}
                </span>
              </span>
              {selected ? (
                <Icon
                  name="Check"
                  className="size-4 shrink-0 text-foreground"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <input
          type="text"
          value={customModel}
          disabled={saving}
          aria-label="Custom Codex prediction model"
          placeholder="Custom model ID (e.g. gpt-6-sol)"
          onChange={(event) => setCustomModel(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submitCustomModel();
            }
          }}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-subtle-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={saving || customModel.trim() === ""}
          onClick={submitCustomModel}
        >
          Use
        </Button>
      </div>
    </div>
  );
}

function usePredictionPaletteItems(
  query: string,
): readonly ExperimentalPluginPaletteItem[] {
  const rpc = useRpc<typeof rpcContract>();

  const config = useSyncExternalStore(subscribeConfig, () => cachedConfig);

  useEffect(() => {
    if (cachedConfig !== null) return;
    void fetchPredictionConfig(rpc, false).catch(() => {});
  }, [rpc]);

  return useMemo(() => {
    const q = query.trim().toLowerCase();
    const currentProvider = config?.provider ?? "same-chat";
    const currentModel = config?.codexModel ?? DEFAULT_CODEX_PREDICTION_MODEL;
    const items: ExperimentalPluginPaletteItem[] = [];

    const switchProvider = (
      nextProvider: PredictionConfigState["provider"],
    ) => {
      void rpc
        .call("configure", { provider: nextProvider })
        .then((next) => {
          setCachedConfig(next);
          toast.success(
            `Switched predictions to ${next.provider === "codex" ? "Fixed Codex" : "Same chat"}.`,
          );
        })
        .catch(() => {
          toast.error("Couldn’t switch prediction provider.");
        });
    };

    const switchModel = (codexModel: string) => {
      void rpc
        .call("configure", { codexModel })
        .then((next) => {
          setCachedConfig(next);
          toast.success(`Prediction model set to ${next.codexModel}.`);
        })
        .catch(() => {
          toast.error("Couldn’t switch prediction model.");
        });
    };

    const providerTarget = currentProvider === "codex" ? "same-chat" : "codex";

    const providerTitle =
      providerTarget === "codex"
        ? "Switch predictions to Fixed Codex"
        : "Switch predictions to Same chat";

    items.push({
      id: "composer-predictions:provider",
      title: providerTitle,
      subtitle:
        providerTarget === "codex"
          ? "Uses Account Pooler Codex allowance"
          : "Uses drafts from each agent’s normal turn",
      section: "Composer Predictions",
      icon: "ArrowReloadHorizontal",
      run: () => switchProvider(providerTarget),
    });

    items.push({
      id: "composer-predictions:model:auto",
      title: "Prediction model: Auto (best eligible)",
      subtitle:
        currentModel === AUTO_CODEX_PREDICTION_MODEL
          ? "Active · Picks a supported model from an eligible account"
          : "Picks a supported model from an eligible account",
      section: "Composer Predictions",
      icon: "Sparkles",
      run: () => switchModel(AUTO_CODEX_PREDICTION_MODEL),
    });

    for (const model of config?.pool?.models ?? []) {
      const plans =
        model.plans.length > 0 ? ` · ${model.plans.join(", ")}` : "";

      const eligibility =
        model.eligibleAccounts > 0
          ? `${model.eligibleAccounts} eligible`
          : "No eligible accounts";

      items.push({
        id: `composer-predictions:model:${model.id}`,
        title: `Prediction model: ${model.id}`,
        subtitle: `${currentModel === model.id ? "Active · " : ""}${eligibility}${plans}`,
        section: "Composer Predictions",
        icon: "MessageSquare",
        run: () => switchModel(model.id),
      });
    }

    if (q === "") return items;

    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [config, query, rpc]);
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "predictions",
    scopes: ["thread"],
    banners: [
      {
        id: "suggestion",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: PredictionBanner,
      },
    ],
    actions: [{ id: "suggest-reply", component: SuggestReplyAction }],
  });
  app.commands.register({
    id: "suggest-reply",
    title: "Suggest a reply",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ threadId }) => {
      if (threadId !== null) forceSuggestion(threadId);
    },
  });
  app.commands.experimental_registerPaletteProvider({
    id: "prediction-settings",
    useItems: usePredictionPaletteItems,
  });
  app.slots.settingsSection({
    id: "models",
    title: "Provider & Codex models",
    description:
      "Switch prediction provider or pick an eligible pooled Codex model.",
    component: PredictionModelsSection,
  });
  app.slots.experimental_appOverlay({
    id: "prediction-sync",
    component: PredictionSync,
  });
});
