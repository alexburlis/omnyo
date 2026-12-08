import { useEffect, type RefObject } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import type { rpcContract } from "./contract.ts";
import type { LayoutTrace } from "./diagnostics-contract.ts";

const STORAGE_KEY = "chat-topics:layout-diagnostics:v1";

const SAMPLE_INTERVAL = 250;

const SEND_INTERVAL = 5000;

const ROW_SELECTOR = "[data-chat-motion-key]";

function createRandomUuid(): string {
  const cryptoApi = globalThis.crypto;

  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);

  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));

  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

export type SampleReason = LayoutTrace["samples"][number]["reason"];

export interface PendingSample<Target> {
  reason: SampleReason;
  target: Target | null;
}

export type SamplerState<Target> =
  | { kind: "idle"; lastSampleAt: number }
  | {
      kind: "scheduled";
      lastSampleAt: number;
      timer: ReturnType<typeof setTimeout>;
      pending: PendingSample<Target>;
    }
  | { kind: "closed" };

export type UploaderState =
  | { kind: "clean"; lastSendAt: number }
  | { kind: "scheduled"; lastSendAt: number; timer: ReturnType<typeof setTimeout> }
  | { kind: "uploading"; dirtySinceSend: boolean; closed: boolean; lastSendAt: number }
  | { kind: "closed"; lastSendAt: number };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export interface DiagnosticsControllerOptions<Target> {
  sampleIntervalMs?: number;
  sendIntervalMs?: number;
  now?: () => number;
  captureSample: (reason: SampleReason, target: Target | null) => boolean;
  upload: () => Promise<void>;
  warn: () => void;
}

export function createDiagnosticsController<Target>({
  sampleIntervalMs = SAMPLE_INTERVAL,
  sendIntervalMs = SEND_INTERVAL,
  now = () => performance.now(),
  captureSample,
  upload,
  warn,
}: DiagnosticsControllerOptions<Target>) {
  let sampler: SamplerState<Target> = { kind: "idle", lastSampleAt: Number.NEGATIVE_INFINITY };
  let uploader: UploaderState = { kind: "clean", lastSendAt: Number.NEGATIVE_INFINITY };

  const startUpload = (closed: boolean) => {
    uploader = { kind: "uploading", dirtySinceSend: false, closed, lastSendAt: now() };
    void upload().then(onUploadSuccess, onUploadFailure);
  };

  const scheduleUpload = () => {
    const timer = setTimeout(() => {
      if (uploader.kind !== "scheduled") return;
      startUpload(false);
    }, sendIntervalMs);

    uploader = { kind: "scheduled", lastSendAt: uploader.lastSendAt, timer };
  };

  function onUploadSuccess() {
    if (uploader.kind !== "uploading") return;

    if (uploader.closed) {
      if (uploader.dirtySinceSend) startUpload(true);
      else uploader = { kind: "closed", lastSendAt: uploader.lastSendAt };

      return;
    }

    if (uploader.dirtySinceSend) scheduleUpload();
    else uploader = { kind: "clean", lastSendAt: uploader.lastSendAt };
  }

  function onUploadFailure() {
    if (uploader.kind !== "uploading") return;
    warn();

    if (uploader.closed) uploader = { kind: "closed", lastSendAt: uploader.lastSendAt };
    else scheduleUpload();
  }

  const markDirty = () => {
    switch (uploader.kind) {
      case "clean":
        scheduleUpload();

        return;
      case "scheduled":
      case "closed":
        return;
      case "uploading":
        uploader.dirtySinceSend = true;

        return;
      default:
        return assertNever(uploader);
    }
  };

  const runCapture = () => {
    if (sampler.kind !== "scheduled") return;
    const pending = sampler.pending;
    sampler = { kind: "idle", lastSampleAt: now() };

    if (captureSample(pending.reason, pending.target)) markDirty();
  };

  const queue = (reason: SampleReason, target: Target | null) => {
    switch (sampler.kind) {
      case "closed":
        return;
      case "scheduled":
        sampler.pending = { reason, target };

        return;
      case "idle": {
        const delay = Math.max(0, sampleIntervalMs - (now() - sampler.lastSampleAt));
        const timer = setTimeout(runCapture, delay);
        sampler = {
          kind: "scheduled",
          lastSampleAt: sampler.lastSampleAt,
          timer,
          pending: { reason, target },
        };

        return;
      }

      default:
        return assertNever(sampler);
    }
  };

  const unmount = (target: Target | null) => {
    if (sampler.kind === "scheduled") clearTimeout(sampler.timer);
    sampler = { kind: "closed" };
    const hasSamples = captureSample("unmount", target);

    switch (uploader.kind) {
      case "clean":
        if (hasSamples) startUpload(true);
        else uploader = { kind: "closed", lastSendAt: uploader.lastSendAt };

        return;
      case "scheduled":
        clearTimeout(uploader.timer);

        if (hasSamples) startUpload(true);
        else uploader = { kind: "closed", lastSendAt: uploader.lastSendAt };

        return;
      case "uploading":
        uploader.closed = true;

        if (hasSamples) uploader.dirtySinceSend = true;

        return;
      case "closed":
        return;
      default:
        return assertNever(uploader);
    }
  };

  const inspect = () => ({ sampler: sampler.kind, uploader: uploader.kind });

  return { queue, unmount, inspect };
}

function rounded(value: number) {
  return Number.isFinite(value) ? Math.max(-1e7, Math.min(1e7, Math.round(value * 10) / 10)) : 0;
}

function vector(value: string): [number, number] {
  const numbers = value.split(/\s+/u).map(Number.parseFloat);

  return [rounded(numbers[0] ?? 0), rounded(numbers[1] ?? 0)];
}

function matrix(value: string): [number, number, number, number, number, number] {
  const parsed = new DOMMatrixReadOnly(value === "none" ? undefined : value);

  return [
    rounded(parsed.a),
    rounded(parsed.b),
    rounded(parsed.c),
    rounded(parsed.d),
    rounded(parsed.e),
    rounded(parsed.f),
  ];
}

export function useListDiagnostics(list: RefObject<HTMLElement | null>) {
  const rpc = useRpc<typeof rpcContract>();

  useEffect(() => {
    const element = list.current;

    if (element === null) return;

    try {
      const previous = localStorage.getItem(STORAGE_KEY);

      if (previous !== null) localStorage.setItem(`${STORAGE_KEY}:previous`, previous);
    } catch {
      console.warn("Chat Topics previous layout diagnostics could not be retained.");
    }

    const startedAt = Date.now();
    const userAgent = navigator.userAgent;

    const trace: LayoutTrace = {
      v: 1,
      session: createRandomUuid(),
      asset: import.meta.url.match(/plugin-app-assets\/([a-f0-9]+)\//u)?.[1] ?? null,
      platform: /Electron\//u.test(userAgent) ? "electron" : "browser",
      chromeVersion: userAgent.match(/Chrome\/([\d.]+)/u)?.[1] ?? null,
      electronVersion: userAgent.match(/Electron\/([\d.]+)/u)?.[1] ?? null,
      startedAt,
      samples: [],
    };

    const ids = new WeakMap<HTMLElement, number>();
    let nextId = 1;
    let hovered: Element | null = null;
    let warned = false;

    const warn = () => {
      if (warned) return;
      warned = true;
      console.warn("Chat Topics layout diagnostics could not be retained or uploaded.");
    };

    const id = (row: Element | null): number | null => {
      if (!(row instanceof HTMLElement)) return null;
      const key = row;
      const found = ids.get(key);

      if (found !== undefined) return found;

      const value = nextId++;
      ids.set(key, value);

      return value;
    };

    const rowOf = (target: EventTarget | null) =>
      target instanceof Element ? target.closest(ROW_SELECTOR) : null;

    const save = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(trace));
      } catch {
        warn();
      }
    };

    const captureSample = (reason: SampleReason, targetElement: Element | null): boolean => {
      if (
        document.visibilityState === "hidden" ||
        document.body.dataset.sidebarDragging === "true" ||
        element.closest(
          '[inert], [data-sidebar-mobile-closing="true"], [data-sidebar-state="collapsed"]',
        ) !== null
      ) {
        return false;
      }

      const target = id(targetElement);
      const viewport = element.getBoundingClientRect();

      if (viewport.width === 0 && viewport.height === 0) {
        return false;
      }

      const root = element.querySelector(".ctf, .ct-space");
      const rootRect = root?.getBoundingClientRect();
      const toolbarRect = element.querySelector(".ct-toolbar")?.getBoundingClientRect();
      const rows = Array.from(element.querySelectorAll<HTMLElement>(ROW_SELECTOR));
      const hoveredIndex = rows.findIndex((row) => row === targetElement);

      const selected = new Set(
        rows
          .filter((row) => {
            const rect = row.getBoundingClientRect();

            return rect.bottom > viewport.top && rect.top < viewport.bottom;
          })
          .slice(0, 6),
      );

      if (hoveredIndex >= 0)
        for (const row of rows.slice(Math.max(0, hoveredIndex - 2), hoveredIndex + 4))
          selected.add(row);
      const selectedRows = Array.from(selected).slice(0, 12);
      const point = targetElement?.getBoundingClientRect();

      const hit =
        point === undefined
          ? null
          : rowOf(
              document.elementFromPoint(point.left + point.width / 2, point.top + point.height / 2),
            );

      trace.samples.push({
        at: rounded(performance.now()),
        reason,
        visibility: "visible",
        target,
        hit: id(hit),
        scrollTop: rounded(element.scrollTop),
        list: { width: rounded(viewport.width), height: rounded(viewport.height) },
        root:
          rootRect === undefined
            ? null
            : { top: rounded(rootRect.top - viewport.top), height: rounded(rootRect.height) },
        toolbar:
          toolbarRect === undefined
            ? null
            : { top: rounded(toolbarRect.top - viewport.top), height: rounded(toolbarRect.height) },
        rows: selectedRows.flatMap((row) => {
          const rowId = id(row);

          if (rowId === null) return [];
          const rect = row.getBoundingClientRect();
          const style = getComputedStyle(row);

          return [
            {
              id: rowId,
              top: rounded(rect.top - viewport.top),
              left: rounded(rect.left - viewport.left),
              width: rounded(rect.width),
              height: rounded(rect.height),
              offsetTop: rounded(row.offsetTop),
              translate: vector(style.translate),
              transform: matrix(style.transform),
              animations: row
                .getAnimations()
                .slice(0, 3)
                .map((animation) => ({
                  state: animation.playState,
                  time:
                    animation.currentTime === null ||
                    !Number.isFinite(Number(animation.currentTime))
                      ? null
                      : rounded(Number(animation.currentTime)),
                })),
            },
          ];
        }),
      });

      if (trace.samples.length > 40) trace.samples.shift();
      save();

      return trace.samples.length > 0;
    };

    const controller = createDiagnosticsController<Element>({
      captureSample,
      upload: async () => {
        const batch = { ...trace, samples: [...trace.samples] };
        await rpc.call("diagnostics.record", { trace: batch });
      },
      warn,
    });

    const over = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const next = rowOf(event.target);

      if (next === hovered) return;
      hovered = next;
      controller.queue("hover", next);
    };

    let idleSampleKind: "idle" | "timeout" | null = null;
    let idleSampleId = 0;

    const cancelIdleSample = () => {
      if (idleSampleKind === "idle") {
        window.cancelIdleCallback(idleSampleId);
      } else if (idleSampleKind === "timeout") {
        window.clearTimeout(idleSampleId);
      }

      idleSampleKind = null;
    };

    const queueIdle = (reason: SampleReason, target: Element | null) => {
      cancelIdleSample();
      const scheduleIdle = window.requestIdleCallback;

      if (scheduleIdle !== undefined) {
        idleSampleKind = "idle";
        idleSampleId = scheduleIdle(
          () => {
            idleSampleKind = null;
            controller.queue(reason, target);
          },
          { timeout: 1500 },
        );

        return;
      }

      idleSampleKind = "timeout";
      idleSampleId = window.setTimeout(() => {
        idleSampleKind = null;
        controller.queue(reason, target);
      }, 400);
    };

    const leave = () => {
      queueIdle("leave", hovered);
      hovered = null;
    };

    const scroll = () => queueIdle("scroll", hovered);
    const observer = new MutationObserver(() => queueIdle("mutation", hovered));
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "data-state"],
    });
    element.addEventListener("pointerover", over, { passive: true });
    element.addEventListener("pointerleave", leave, { passive: true });
    element.addEventListener("scroll", scroll, { passive: true });

    return () => {
      cancelIdleSample();
      observer.disconnect();
      element.removeEventListener("pointerover", over);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("scroll", scroll);
      controller.unmount(hovered);
    };
  }, [list, rpc]);
}
