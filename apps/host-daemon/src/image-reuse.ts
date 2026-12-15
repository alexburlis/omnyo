import {
  historyScope,
  imageOffer,
  type ImageOffer,
} from "omnyo-plugin-account-pool/history";
import type { StagedPromptImage } from "./command-handlers/prompt-attachments.js";

export interface ImageTiming {
  source: "attachment" | "tool";
  leadMs: number;
}

interface PendingImages {
  attachments: { readyAtMs: number; offer?: ImageOffer }[];
  toolReadyAt?: number;
  lastPost?: number;
}

/** Consume proxy-local offers once to avoid rescanning long histories on subsequent turns. */
export class PendingImageIndex {
  private readonly pending = new Map<string, PendingImages>();
  constructor(private readonly onTiming?: (timing: ImageTiming) => void) {}

  private forToken(token: string): PendingImages {
    const key = historyScope(token, "image-ready");
    const existing = this.pending.get(key);

    if (existing) this.pending.delete(key);
    else if (this.pending.size >= 64)
      this.pending.delete(this.pending.keys().next().value!);
    const value = existing ?? { attachments: [] };
    this.pending.set(key, value);

    return value;
  }

  staged(token: string, image: StagedPromptImage): void {
    const { attachments } = this.forToken(token);

    if (attachments.length >= 16) attachments.shift();
    attachments.push({
      readyAtMs: image.readyAtMs,
      offer: image.ticket ? imageOffer(image.ticket, image.bytes) : undefined,
    });
  }

  toolReady(token: string, readyAtMs: number): void {
    const state = this.forToken(token);

    // INVARIANT: The local HTTP request and the bridge notification travel independently.
    if (state.lastPost !== undefined && state.lastPost >= readyAtMs) {
      this.measure("tool", state.lastPost, readyAtMs);
    } else state.toolReadyAt = readyAtMs;
  }

  private measure(
    source: ImageTiming["source"],
    post: number,
    ready: number,
  ): boolean {
    const leadMs = post - ready;

    if (leadMs < 0 || leadMs >= 280_000) return false;
    this.onTiming?.({ source, leadMs });

    return true;
  }

  take(token: string, now: number): ImageOffer[] {
    const state = this.forToken(token);
    state.lastPost = now;

    if (state.toolReadyAt !== undefined) {
      this.measure("tool", now, state.toolReadyAt);
      delete state.toolReadyAt;
    }

    const offers: ImageOffer[] = [];

    for (const { offer, readyAtMs } of state.attachments.splice(0)) {
      if (this.measure("attachment", now, readyAtMs) && offer)
        offers.push(offer);
    }

    return offers;
  }

  clear(): void {
    this.pending.clear();
  }
}
