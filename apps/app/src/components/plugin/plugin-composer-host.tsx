import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ComposerSelection,
  ComposerSubmitOptions,
  ComposerView,
  JsonValue,
  PluginComposerScope,
} from "@omnyo/plugin-sdk";
import { isComposerDraftEmpty } from "@omnyo/plugin-sdk/internal/composer-view";
import type { PromptDraftState } from "@omnyo/client-core";
import type {
  PromptDraftController,
  PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import type { ComposerSendSlot } from "@/lib/composer-send-queue";
import type { CapturedAttachmentUploads } from "@/components/promptbox/usePendingAttachmentUploads";
import type { CapturedVoiceTranscriptions } from "@/lib/voice-transcription-store";

export interface PluginComposerHost {
  scope: PluginComposerScope;
  textEffectKey: string;
  draftScope?: PromptDraftScope;
  getCurrent(): PromptDraftState;
  subscribeDraft(listener: () => void): () => void;
  getSelection?(): ComposerSelection;
  subscribeSelection?(listener: () => void): () => void;
  setDraft(next: PromptDraftState): void;
  isAvailable?(): boolean;
  focus(): void;
  submit?(
    options: ComposerSubmitOptions,
    pluginSubmission: { pluginId: string; data: JsonValue } | undefined,
  ): Promise<void>;
  submitDraft?(
    draft: PromptDraftState,
    options: ComposerSubmitOptions,
    pluginSubmission: { pluginId: string; data: JsonValue } | undefined,
    sendReservation?: ComposerSendSlot,
    capturedUploads?: CapturedAttachmentUploads | null,
  ): Promise<void>;
  submitVoiceDraft?(
    draft: PromptDraftState,
    pendingVoice: CapturedVoiceTranscriptions,
    sendReservation?: ComposerSendSlot,
    capturedUploads?: CapturedAttachmentUploads | null,
  ): Promise<void>;
  reserveSubmission?(): ComposerSendSlot;
  captureAttachments?(): CapturedAttachmentUploads | null;
  captureVoiceTranscriptions?(): CapturedVoiceTranscriptions | null;
  setSelection?(selection: ComposerSelection): Promise<ComposerSelection>;
}

export function composerScopeIdentity(scope: PluginComposerScope): string {
  switch (scope.kind) {
    case "thread":
      return `thread/${scope.threadId}`;
    case "queued-message":
      return `queued-message/${scope.threadId}/${scope.queuedMessageId}`;
    case "new-thread":
      return `new-thread/${scope.projectId ?? "unresolved"}`;
  }
}

const subscribeToNoDraft = () => () => {};

const getNoDraft = () => null;

export function usePluginComposerHostDraft(
  host: PluginComposerHost | null,
): PromptDraftState | null {
  const subscribe = host?.subscribeDraft ?? subscribeToNoDraft;
  const getSnapshot = host?.getCurrent ?? getNoDraft;

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useComposerHostDraftNotifier(
  draft: PromptDraftState | Pick<PromptDraftController, "subscribe"> | null,
): (listener: () => void) => () => void {
  const [store] = useState(() => {
    const listeners = new Set<() => void>();

    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      notify: () => {
        for (const listener of [...listeners]) listener();
      },
    };
  });

  const previousDraftRef = useRef(draft);
  useLayoutEffect(() => {
    const unsubscribe =
      draft && "subscribe" in draft ? draft.subscribe(store.notify) : undefined;

    if (previousDraftRef.current !== draft) {
      previousDraftRef.current = draft;
      store.notify();
    }

    return unsubscribe;
  }, [draft, store]);

  return store.subscribe;
}

function createComposerSelectionStore(key: string, initial: ComposerSelection) {
  let current = initial;
  const listeners = new Set<() => void>();

  return {
    key,
    getSelection: () => current,
    subscribeSelection: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    publish: (next: ComposerSelection) => {
      if (current === next) return;
      current = next;

      for (const listener of [...listeners]) listener();
    },
  };
}

export function useComposerHostSelection(
  key: string,
  selection: ComposerSelection,
): Required<Pick<PluginComposerHost, "getSelection" | "subscribeSelection">> {
  const [binding, setBinding] = useState(() =>
    createComposerSelectionStore(key, selection),
  );

  let store = binding;

  if (binding.key !== key) {
    store = createComposerSelectionStore(key, selection);
    setBinding(store);
  }

  useLayoutEffect(() => {
    store.publish(selection);
  }, [selection, store]);

  return store;
}

interface PluginComposerViewModelInput {
  scope: PluginComposerScope;
  layout: ComposerView["layout"];
  text: string;
  attachmentCount: number;
  isRunning: boolean;
  isSubmitting: boolean;
}

export function usePluginComposerViewModel({
  scope,
  layout,
  text,
  attachmentCount,
  isRunning,
  isSubmitting,
}: PluginComposerViewModelInput): ComposerView {
  return useMemo(
    () => ({
      scope,
      layout,
      draft: {
        text,
        isEmpty: isComposerDraftEmpty(text, attachmentCount),
        attachmentCount,
      },
      run: { isRunning, isSubmitting },
    }),
    [attachmentCount, isRunning, isSubmitting, layout, scope, text],
  );
}

const PluginComposerHostContext = createContext<
  PluginComposerHost | null | undefined
>(undefined);

export type PluginComposerStaticView = Omit<ComposerView, "draft">;

export function usePluginComposerStaticViewModel({
  scope,
  layout,
  isRunning,
  isSubmitting,
}: Omit<
  PluginComposerViewModelInput,
  "text" | "attachmentCount"
>): PluginComposerStaticView {
  return useMemo(
    () => ({
      scope,
      layout,
      run: { isRunning, isSubmitting },
    }),
    [isRunning, isSubmitting, layout, scope],
  );
}

const PluginComposerStaticViewContext = createContext<
  PluginComposerStaticView | undefined
>(undefined);

const PluginComposerDraftViewContext = createContext<
  ComposerView["draft"] | undefined
>(undefined);

type PluginComposerViewProviderProps =
  | { children: ReactNode; value: ComposerView; staticView?: undefined }
  | {
      children: ReactNode;
      value?: undefined;
      staticView: PluginComposerStaticView;
    };

export function PluginComposerViewProvider({
  children,
  value,
  staticView: staticViewProp,
}: PluginComposerViewProviderProps) {
  const source = value ?? staticViewProp;
  const { isRunning, isSubmitting } = source.run;
  const scope = source.scope;
  const scopeKind = scope.kind;
  const scopeProjectId = scope.kind === "new-thread" ? scope.projectId : null;

  const scopeThreadId =
    scope.kind === "thread" || scope.kind === "queued-message"
      ? scope.threadId
      : null;

  const scopeQueuedMessageId =
    scope.kind === "queued-message" ? scope.queuedMessageId : null;

  const stableScope = useMemo<ComposerView["scope"]>(() => {
    switch (scopeKind) {
      case "thread":
        return { kind: "thread", threadId: scopeThreadId! };
      case "queued-message":
        return {
          kind: "queued-message",
          threadId: scopeThreadId!,
          queuedMessageId: scopeQueuedMessageId!,
        };
      case "new-thread":
        return { kind: "new-thread", projectId: scopeProjectId };
    }
  }, [scopeKind, scopeProjectId, scopeQueuedMessageId, scopeThreadId]);

  const staticView = useMemo<PluginComposerStaticView>(
    () => ({
      scope: stableScope,
      layout: source.layout,
      run: { isRunning, isSubmitting },
    }),
    [isRunning, isSubmitting, source.layout, stableScope],
  );

  return (
    <PluginComposerStaticViewContext.Provider value={staticView}>
      <PluginComposerDraftViewContext.Provider value={value?.draft}>
        {children}
      </PluginComposerDraftViewContext.Provider>
    </PluginComposerStaticViewContext.Provider>
  );
}

export function useOptionalPluginComposerStaticView():
  | PluginComposerStaticView
  | undefined {
  return useContext(PluginComposerStaticViewContext);
}

export function useOptionalPluginComposerView(options?: {
  subscribeHostDraft?: boolean;
}): ComposerView | undefined {
  const staticView = useContext(PluginComposerStaticViewContext);
  const draft = useContext(PluginComposerDraftViewContext);
  const host = usePluginComposerHost();

  const shouldSubscribeHostDraft =
    (options?.subscribeHostDraft ?? true) &&
    staticView !== undefined &&
    draft === undefined;

  const hostDraft = usePluginComposerHostDraft(
    shouldSubscribeHostDraft ? host : null,
  );

  return useMemo(() => {
    if (staticView === undefined) return undefined;

    if (draft !== undefined) return { ...staticView, draft };

    if (hostDraft === null) return undefined;

    const attachmentCount = hostDraft.attachments.length;

    return {
      ...staticView,
      draft: {
        text: hostDraft.text,
        isEmpty: isComposerDraftEmpty(hostDraft.text, attachmentCount),
        attachmentCount,
      },
    };
  }, [draft, hostDraft, staticView]);
}

interface PluginComposerHostStore {
  getSnapshot(): PluginComposerHost | null;
  subscribe(listener: () => void): () => void;
  publish(owner: symbol, host: PluginComposerHost | null): void;
  clear(owner: symbol): void;
}

function createPluginComposerHostStore(): PluginComposerHostStore {
  let current: { owner: symbol; host: PluginComposerHost | null } | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  return {
    getSnapshot: () => current?.host ?? null,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    publish: (owner, host) => {
      if (current?.owner === owner && current.host === host) return;
      current = { owner, host };
      notify();
    },
    clear: (owner) => {
      if (current?.owner !== owner) return;
      current = null;
      notify();
    },
  };
}

const PluginComposerHostStoreContext =
  createContext<PluginComposerHostStore | null>(null);

const subscribeToNoHost = () => () => {};

const getNoHost = () => null;

export function PluginComposerHostProvider({
  children,
  value,
}: {
  children: ReactNode;
  value: PluginComposerHost | null;
}) {
  return (
    <PluginComposerHostContext.Provider value={value}>
      {children}
    </PluginComposerHostContext.Provider>
  );
}

export function PluginComposerHostScopeProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [store] = useState(createPluginComposerHostStore);

  return (
    <PluginComposerHostStoreContext.Provider value={store}>
      {children}
    </PluginComposerHostStoreContext.Provider>
  );
}

export function usePublishPluginComposerHost(
  host: PluginComposerHost | null,
): void {
  const store = useContext(PluginComposerHostStoreContext);
  const [owner] = useState(() => Symbol("plugin-composer-host"));

  useLayoutEffect(() => {
    store?.publish(owner, host);
  }, [host, owner, store]);

  useEffect(
    () => () => {
      store?.clear(owner);
    },
    [owner, store],
  );
}

export function usePluginComposerHost(): PluginComposerHost | null {
  const directHost = useContext(PluginComposerHostContext);
  const store = useContext(PluginComposerHostStoreContext);

  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? subscribeToNoHost(),
    [store],
  );

  const getSnapshot = useCallback(
    () => store?.getSnapshot() ?? getNoHost(),
    [store],
  );

  const publishedHost = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );

  return directHost !== undefined ? directHost : publishedHost;
}
