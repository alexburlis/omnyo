import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasNode } from "../contract";
import { frameCount } from "../lib/node-rendering";
import { observeIntersection, observeResize } from "./observer-pool";
import { scheduleFrameRealization } from "./realization-queue";

export const DESKTOP_OFFSCREEN_IFRAME_LIMIT = 48;

export const MOBILE_OFFSCREEN_IFRAME_LIMIT = 16;

export function offscreenHeavyLimit(): number {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "undefined" &&
    window.matchMedia("(pointer: coarse)").matches
  )
    return MOBILE_OFFSCREEN_IFRAME_LIMIT;

  return DESKTOP_OFFSCREEN_IFRAME_LIMIT;
}

const offscreenLru = new Map<string, () => void>();

function touchOffscreenHeavy(key: string, unrealize: () => void) {
  if (offscreenLru.has(key)) offscreenLru.delete(key);
  offscreenLru.set(key, unrealize);

  const limit = offscreenHeavyLimit();

  while (offscreenLru.size > limit) {
    const oldest = offscreenLru.entries().next().value;

    if (oldest === undefined) break;
    offscreenLru.delete(oldest[0]);
    oldest[1]();
  }
}

function removeOffscreenHeavy(key: string) {
  offscreenLru.delete(key);
}

export type FramePhase = "initial" | "started" | "debouncing";

export interface MeasurementContext {
  eager: boolean;
  measureKey: string | null;
  hasFrames: boolean;
  mediaAssetId: string | null;
}

export type MeasurementState =
  | { kind: "deferred" }
  | { kind: "waitingData"; sourceKey: null }
  | {
      kind: "waitingFrame";
      sourceKey: string | null;
      reportedKey: string;
      phase: FramePhase;
      reports: number;
    }
  | {
      kind: "waitingMedia";
      sourceKey: string | null;
      reportedKey: string;
      assetId: string;
    }
  | {
      kind: "settled";
      sourceKey: string | null;
      reportedKey: string;
      settledAssetId: string | null;
    };

export type MeasurementEvent =
  | { type: "REALIZE"; context: MeasurementContext }
  | { type: "SYNC"; context: MeasurementContext }
  | { type: "DATA_TIMEOUT"; context: MeasurementContext }
  | { type: "FRAME_DOCUMENT"; context: MeasurementContext }
  | { type: "FRAME_LOADED" }
  | { type: "FRAME_HEIGHT" }
  | { type: "FRAME_SETTLED"; context: MeasurementContext }
  | { type: "MEDIA_READY"; assetId: string }
  | { type: "MEDIA_TIMEOUT" }
  | { type: "UNREALIZE" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function enterMeasuredStage(
  sourceKey: string | null,
  reportedKey: string,
  context: MeasurementContext,
  settledAssetId: string | null,
): MeasurementState {
  if (context.hasFrames)
    return {
      kind: "waitingFrame",
      sourceKey,
      reportedKey,
      phase: "initial",
      reports: 0,
    };

  if (context.mediaAssetId !== null && settledAssetId !== context.mediaAssetId)
    return {
      kind: "waitingMedia",
      sourceKey,
      reportedKey,
      assetId: context.mediaAssetId,
    };

  return {
    kind: "settled",
    sourceKey,
    reportedKey,
    settledAssetId: context.mediaAssetId,
  };
}

function enterAfterRealize(context: MeasurementContext): MeasurementState {
  if (context.measureKey === null) return { kind: "waitingData", sourceKey: null };

  return enterMeasuredStage(context.measureKey, context.measureKey, context, null);
}

export function transitionMeasurement(
  state: MeasurementState,
  event: MeasurementEvent,
): MeasurementState {
  if (event.type === "UNREALIZE") return state.kind === "deferred" ? state : { kind: "deferred" };

  switch (event.type) {
    case "REALIZE":
      return state.kind === "deferred" ? enterAfterRealize(event.context) : state;

    case "DATA_TIMEOUT":
      return state.kind === "waitingData"
        ? enterMeasuredStage(state.sourceKey, "", event.context, null)
        : state;

    case "FRAME_DOCUMENT":
      switch (state.kind) {
        case "deferred":
        case "waitingData":
          return state;
        case "waitingFrame":
          return state.phase === "initial" && state.reports === 0
            ? state
            : { ...state, phase: "initial", reports: 0 };
        case "waitingMedia":
        case "settled":
          return event.context.hasFrames
            ? {
                kind: "waitingFrame",
                sourceKey: state.sourceKey,
                reportedKey: state.reportedKey,
                phase: "initial",
                reports: 0,
              }
            : state;
        default:
          return assertNever(state);
      }

    case "FRAME_LOADED":
      return state.kind === "waitingFrame" && state.phase === "initial"
        ? { ...state, phase: "started" }
        : state;

    case "FRAME_HEIGHT":
      return state.kind === "waitingFrame"
        ? { ...state, phase: "debouncing", reports: state.reports + 1 }
        : state;

    case "FRAME_SETTLED":
      if (state.kind !== "waitingFrame") return state;

      if (event.context.mediaAssetId !== null)
        return {
          kind: "waitingMedia",
          sourceKey: state.sourceKey,
          reportedKey: state.reportedKey,
          assetId: event.context.mediaAssetId,
        };

      return {
        kind: "settled",
        sourceKey: state.sourceKey,
        reportedKey: state.reportedKey,
        settledAssetId: null,
      };

    case "MEDIA_READY":
      return state.kind === "waitingMedia" && state.assetId === event.assetId
        ? {
            kind: "settled",
            sourceKey: state.sourceKey,
            reportedKey: state.reportedKey,
            settledAssetId: event.assetId,
          }
        : state;

    case "MEDIA_TIMEOUT":
      return state.kind === "waitingMedia"
        ? {
            kind: "settled",
            sourceKey: state.sourceKey,
            reportedKey: state.reportedKey,
            settledAssetId: state.assetId,
          }
        : state;

    case "SYNC":
      switch (state.kind) {
        case "deferred":
          return event.context.eager ? enterAfterRealize(event.context) : state;

        case "waitingData":
          return event.context.measureKey === null
            ? state
            : enterMeasuredStage(
                event.context.measureKey,
                event.context.measureKey,
                event.context,
                null,
              );

        case "waitingFrame":
          if (event.context.measureKey !== state.sourceKey) {
            if (event.context.measureKey === null) return { kind: "waitingData", sourceKey: null };

            return enterMeasuredStage(
              event.context.measureKey,
              event.context.measureKey,
              event.context,
              null,
            );
          }

          if (!event.context.hasFrames)
            return enterMeasuredStage(state.sourceKey, state.reportedKey, event.context, null);

          return state;

        case "waitingMedia":
          if (event.context.measureKey !== state.sourceKey) {
            if (event.context.measureKey === null) return { kind: "waitingData", sourceKey: null };

            return enterMeasuredStage(
              event.context.measureKey,
              event.context.measureKey,
              event.context,
              null,
            );
          }

          if (event.context.hasFrames)
            return enterMeasuredStage(state.sourceKey, state.reportedKey, event.context, null);

          if (event.context.mediaAssetId === null)
            return {
              kind: "settled",
              sourceKey: state.sourceKey,
              reportedKey: state.reportedKey,
              settledAssetId: null,
            };

          if (event.context.mediaAssetId !== state.assetId)
            return {
              kind: "waitingMedia",
              sourceKey: state.sourceKey,
              reportedKey: state.reportedKey,
              assetId: event.context.mediaAssetId,
            };

          return state;

        case "settled":
          if (event.context.measureKey !== state.sourceKey) {
            if (event.context.measureKey === null) return { kind: "waitingData", sourceKey: null };

            return enterMeasuredStage(
              event.context.measureKey,
              event.context.measureKey,
              event.context,
              state.settledAssetId,
            );
          }

          if (
            event.context.mediaAssetId !== null &&
            state.settledAssetId !== event.context.mediaAssetId
          )
            return {
              kind: "waitingMedia",
              sourceKey: state.sourceKey,
              reportedKey: state.reportedKey,
              assetId: event.context.mediaAssetId,
            };

          if (event.context.mediaAssetId === null && state.settledAssetId !== null)
            return { ...state, settledAssetId: null };

          return state;

        default:
          return assertNever(state);
      }

    default:
      return assertNever(event);
  }
}

interface MeasurementProps {
  node: CanvasNode;
  threadId?: string;
  eager: boolean;
  measureKey: string | null;
  remembered: boolean;
  measuring: boolean;
  inViewport?: boolean;
  interacting?: boolean;
  protectedLive?: boolean;
  onMeasure?(id: string, height: number, key: string): void;
  onRealization?(id: string, realized: boolean): void;
}

export function useNodeMeasurement({
  node,
  threadId,
  eager,
  measureKey,
  remembered,
  measuring,
  inViewport = true,
  protectedLive = false,
  onMeasure,
  onRealization,
}: MeasurementProps) {
  const element = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const heavy = node.kind === "html" || node.kind === "image" || node.kind === "video";

  const mediaAssetId =
    !node.binding && (node.kind === "image" || node.kind === "video") ? node.assetId : null;

  const hasFrames = frameCount(node, threadId) > 0;
  const context: MeasurementContext = { eager, measureKey, hasFrames, mediaAssetId };
  const contextRef = useRef(context);
  contextRef.current = context;

  const [rawState, setRawState] = useState<MeasurementState>(() =>
    eager || !heavy || (inViewport && typeof IntersectionObserver === "undefined")
      ? enterAfterRealize(context)
      : { kind: "deferred" },
  );

  const state = transitionMeasurement(rawState, { type: "SYNC", context });

  if (state !== rawState) setRawState(state);

  const send = useCallback(
    (event: MeasurementEvent) => setRawState((current) => transitionMeasurement(current, event)),
    [],
  );

  const realized = state.kind !== "deferred";
  const settled = state.kind === "settled";
  const settledKey = state.kind === "settled" ? state.reportedKey : null;
  const realization = useRef(onRealization);
  realization.current = onRealization;
  const lruKey = `${threadId ?? ""}::${node.id}::${measuring ? "m" : "c"}`;

  const evictableOffscreen =
    realized && hasFrames && !eager && !protectedLive && !measuring && !inViewport;

  useEffect(() => {
    realization.current?.(node.id, realized);
  }, [realized, node.id]);

  useEffect(() => {
    if (!evictableOffscreen) {
      removeOffscreenHeavy(lruKey);

      return;
    }

    touchOffscreenHeavy(lruKey, () => send({ type: "UNREALIZE" }));

    return () => removeOffscreenHeavy(lruKey);
  }, [evictableOffscreen, lruKey, send]);

  useEffect(() => {
    const target = element.current;

    if (realized || target === null || !inViewport) return;

    if (typeof IntersectionObserver === "undefined") {
      send({ type: "REALIZE", context: contextRef.current });

      return;
    }

    let cleanedUp = false;
    let triggered = false;
    let stop: (() => void) | null = null;
    let cancelQueued: (() => void) | null = null;

    const triggerRealize = () => {
      if (cleanedUp) return;

      if (contextRef.current.hasFrames && !contextRef.current.eager) {
        cancelQueued = scheduleFrameRealization(() => {
          if (!cleanedUp) send({ type: "REALIZE", context: contextRef.current });
        });
      } else {
        send({ type: "REALIZE", context: contextRef.current });
      }
    };

    const unobserve = observeIntersection(
      target,
      { root: target.closest(".cnv-board"), rootMargin: "1500px" },
      (entry) => {
        if (cleanedUp) return;

        if (entry.isIntersecting) {
          if (triggered) return;
          triggered = true;
          stop?.();
          triggerRealize();
        } else {
          realization.current?.(node.id, false);
        }
      },
    );

    stop = unobserve;

    return () => {
      cleanedUp = true;
      cancelQueued?.();
      unobserve();
    };
  }, [realized, inViewport, node.id, send]);

  useEffect(() => {
    if (state.kind !== "waitingData" || remembered) return;

    const timer = window.setTimeout(
      () => send({ type: "DATA_TIMEOUT", context: contextRef.current }),
      1000,
    );

    return () => window.clearTimeout(timer);
  }, [state.kind, remembered, send]);

  const framePhase = state.kind === "waitingFrame" ? state.phase : null;
  const frameReports = state.kind === "waitingFrame" ? state.reports : 0;
  const frameKey = state.kind === "waitingFrame" ? state.reportedKey : null;

  useEffect(() => {
    if (framePhase === null || framePhase === "initial") return;
    const delay = framePhase === "started" ? 250 : 120;

    const timer = window.setTimeout(
      () => send({ type: "FRAME_SETTLED", context: contextRef.current }),
      delay,
    );

    return () => window.clearTimeout(timer);
  }, [framePhase, frameReports, frameKey, send]);

  const waitingAssetId = state.kind === "waitingMedia" ? state.assetId : null;

  useEffect(() => {
    if (waitingAssetId === null) return;
    const timer = window.setTimeout(() => send({ type: "MEDIA_TIMEOUT" }), 1000);

    return () => window.clearTimeout(timer);
  }, [waitingAssetId, send]);

  useEffect(() => {
    const target = element.current;

    if (target === null || onMeasure === undefined || settledKey === null) return;

    const unobserveTarget = observeResize(target, (entry) => {
      if (!target.isConnected || entry === undefined) return;
      const boxSize = entry.borderBoxSize[0];

      if (boxSize !== undefined && boxSize.blockSize > 0)
        onMeasure(node.id, Math.ceil(boxSize.blockSize), settledKey);
    });

    return () => {
      unobserveTarget();
    };
  }, [node.id, onMeasure, settledKey, measuring]);

  const frameDocument = useCallback(
    () => send({ type: "FRAME_DOCUMENT", context: contextRef.current }),
    [send],
  );

  const frameHeight = useCallback(() => send({ type: "FRAME_HEIGHT" }), [send]);

  const mediaReady = useCallback(
    (assetId: string) => send({ type: "MEDIA_READY", assetId }),
    [send],
  );

  const frameLoaded = useCallback(() => send({ type: "FRAME_LOADED" }), [send]);

  return {
    element,
    content,
    realized,
    settled,
    frameDocument,
    frameHeight,
    mediaReady,
    frameLoaded,
  };
}
