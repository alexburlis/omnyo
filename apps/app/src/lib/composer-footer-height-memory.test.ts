// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  recallComposerBoxHeight,
  recallComposerPanelsHeight,
  recallInlineCompanionHeight,
  recallReadOnlyFooterHeight,
  rememberComposerBoxHeight,
  rememberComposerPanelsHeight,
  rememberDefaultComposerBoxHeight,
  rememberInlineCompanionHeight,
  rememberReadOnlyFooterHeight,
  resetComposerFooterHeightMemoryForTest,
} from "./composer-footer-height-memory";

const DESKTOP_ROOMY = { compact: false, coarse: false, roomy: true };

const MOBILE_COARSE = { compact: true, coarse: true, roomy: false };

afterEach(() => {
  resetComposerFooterHeightMemoryForTest();
});

describe("composer-footer-height-memory", () => {
  it("falls back to the bucket baseline until a thread records its own height", () => {
    expect(recallComposerBoxHeight("thr_1", DESKTOP_ROOMY)).toBeNull();

    rememberDefaultComposerBoxHeight(DESKTOP_ROOMY, 87.5);
    expect(recallComposerBoxHeight("thr_1", DESKTOP_ROOMY)).toBe(87.5);
    expect(recallComposerBoxHeight("thr_1", MOBILE_COARSE)).toBeNull();

    rememberComposerBoxHeight("thr_1", DESKTOP_ROOMY, 123.5);
    expect(recallComposerBoxHeight("thr_1", DESKTOP_ROOMY)).toBe(123.5);
    expect(recallComposerBoxHeight("thr_2", DESKTOP_ROOMY)).toBe(87.5);
  });

  it("keeps read-only footer heights isolated from editable composer heights", () => {
    rememberDefaultComposerBoxHeight(DESKTOP_ROOMY, 87.5);
    rememberReadOnlyFooterHeight("thr_arch", DESKTOP_ROOMY, 49.5);

    expect(recallReadOnlyFooterHeight("thr_arch", DESKTOP_ROOMY)).toBe(49.5);
    expect(recallReadOnlyFooterHeight("thr_other", DESKTOP_ROOMY)).toBeNull();
  });

  it("ignores zero, negative, NaN, and oversized heights", () => {
    rememberComposerBoxHeight("thr_bad", DESKTOP_ROOMY, 0);
    rememberComposerBoxHeight("thr_bad", DESKTOP_ROOMY, -10);
    rememberComposerBoxHeight("thr_bad", DESKTOP_ROOMY, Number.NaN);
    rememberComposerBoxHeight("thr_bad", DESKTOP_ROOMY, 5000);

    expect(recallComposerBoxHeight("thr_bad", DESKTOP_ROOMY)).toBeNull();
  });

  it("remembers composer panel height per thread with a non-zero bucket fallback", () => {
    expect(recallComposerPanelsHeight("thr_p", DESKTOP_ROOMY)).toBeNull();
    rememberComposerPanelsHeight("thr_p", DESKTOP_ROOMY, 36);
    expect(recallComposerPanelsHeight("thr_p", DESKTOP_ROOMY)).toBe(36);
    expect(recallComposerPanelsHeight("thr_q", DESKTOP_ROOMY)).toBe(36);
    rememberComposerPanelsHeight("thr_none", DESKTOP_ROOMY, 0);
    expect(recallComposerPanelsHeight("thr_none", DESKTOP_ROOMY)).toBe(0);
    expect(recallComposerPanelsHeight("thr_q", DESKTOP_ROOMY)).toBe(36);
  });

  it("does not promote expanded panel heights into the cross-thread default bucket", () => {
    expect(recallComposerPanelsHeight("thr_other", DESKTOP_ROOMY)).toBeNull();
    rememberComposerPanelsHeight("thr_expanded", DESKTOP_ROOMY, 240);
    expect(recallComposerPanelsHeight("thr_expanded", DESKTOP_ROOMY)).toBe(240);
    expect(recallComposerPanelsHeight("thr_other", DESKTOP_ROOMY)).toBeNull();
  });

  it("keeps inline companion heights strictly per thread without a bucket fallback", () => {
    expect(recallInlineCompanionHeight("thr_a", MOBILE_COARSE)).toBeNull();
    rememberInlineCompanionHeight("thr_a", MOBILE_COARSE, 52.5);
    expect(recallInlineCompanionHeight("thr_a", MOBILE_COARSE)).toBe(52.5);
    expect(recallInlineCompanionHeight("thr_b", MOBILE_COARSE)).toBeNull();
    rememberInlineCompanionHeight("thr_a", MOBILE_COARSE, 0);
    expect(recallInlineCompanionHeight("thr_a", MOBILE_COARSE)).toBe(52.5);
  });
});
