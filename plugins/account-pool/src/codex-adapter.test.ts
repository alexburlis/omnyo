import { describe, expect, it } from "vitest";
import { codexQuotaFromUsage, createCodexAdapter } from "./codex-adapter.js";
import { extraUsageSchema, type AccountQuota } from "./contracts.js";
import { isQuotaExhausted } from "./quota.js";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

function emptyQuota(): AccountQuota {
  return {
    accountId: ACCOUNT_ID,
    fiveHourUtilization: null,
    fiveHourResetAt: null,
    fiveHourStatus: null,
    sevenDayUtilization: null,
    sevenDayResetAt: null,
    sevenDayStatus: null,
    representativeClaim: null,
    familyWeekly: {
      fable: null,
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    },
    limitWindows: [],
    extraUsage: null,
    usageRestriction: null,
    observedAt: null,
    heldUntil: null,
    error: null,
  };
}

const adapter = createCodexAdapter({
  refreshUrl: "https://auth.example/oauth/token",
  usageUrl: "https://usage.example/usage",
});

describe("Codex credit observations", () => {
  it("accepts legacy stored credit observations and validates explicit units", () => {
    const legacy = {
      status: "allowed",
      hasCredits: true,
      unlimited: false,
      observedAt: 1000,
      source: "usage",
    };

    expect(extraUsageSchema.safeParse(legacy).success).toBe(true);
    expect(
      extraUsageSchema.parse({
        ...legacy,
        creditBalance: { unit: "currency", amount: 3.25, currency: "USD" },
      }).creditBalance,
    ).toEqual({ unit: "currency", amount: 3.25, currency: "USD" });
    expect(
      extraUsageSchema.safeParse({
        ...legacy,
        creditBalance: { unit: "points", amount: Infinity },
      }).success,
    ).toBe(false);
    expect(
      extraUsageSchema.safeParse({
        ...legacy,
        creditBalance: { unit: "currency", amount: 3.25 },
      }).success,
    ).toBe(false);
  });

  it.each([
    ["12.5", 12.5],
    [0, 0],
    ["0", 0],
    [24, 24],
    [undefined, null],
    [null, null],
    ["", null],
    ["  ", null],
    ["invalid", null],
    [-1, null],
    ["-1", null],
    [Infinity, null],
    [NaN, null],
    [true, null],
    [{}, null],
  ])(
    "preserves finite nonnegative credit points from usage %j",
    (balance, amount) => {
      const quota = codexQuotaFromUsage(
        ACCOUNT_ID,
        { credits: { has_credits: true, unlimited: false, balance } },
        emptyQuota(),
        1000,
      );

      expect(quota?.extraUsage?.creditBalance).toEqual(
        amount === null ? null : { unit: "points", amount },
      );
      expect(quota?.extraUsage?.status).toBe("allowed");
    },
  );

  it("reads balance-only headers without inventing spend permission", () => {
    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({ "x-codex-credits-balance": "37.25" }),
      emptyQuota(),
      "other",
      1000,
    );

    expect(quota.extraUsage).toMatchObject({
      creditBalance: { unit: "points", amount: 37.25 },
      status: "rejected",
      hasCredits: null,
      unlimited: null,
    });
  });

  it.each([
    ["0", 0],
    ["1.5", 1.5],
    ["NaN", null],
    ["-2", null],
    ["", null],
  ])(
    "parses balance headers %j while preserving credit availability",
    (balance, amount) => {
      const quota = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({
          "x-codex-credits-has-credits": "true",
          "x-codex-credits-unlimited": "false",
          "x-codex-credits-balance": String(balance),
        }),
        emptyQuota(),
        "other",
        1000,
      );

      expect(quota.extraUsage?.creditBalance).toEqual(
        amount === null ? null : { unit: "points", amount },
      );
      expect(quota.extraUsage?.status).toBe("allowed");
    },
  );

  it("accepts credit-only usage and headers without erasing allowance on unrelated updates", () => {
    const quota = codexQuotaFromUsage(
      ACCOUNT_ID,
      { credits: { has_credits: true, unlimited: false, balance: "20" } },
      emptyQuota(),
      1000,
    );

    expect(quota?.extraUsage).toEqual({
      status: "allowed",
      hasCredits: true,
      unlimited: false,
      creditBalance: { unit: "points", amount: 20 },
      source: "usage",
      observedAt: 1000,
    });

    if (quota === null) throw new Error("Expected credit observation");

    const updated = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-primary-used-percent": "100",
        "x-codex-primary-reset-at": "4102444800",
      }),
      quota,
      "other",
      2000,
    );

    expect(updated.extraUsage).toEqual(quota.extraUsage);

    const spent = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-credits-has-credits": "0",
        "x-codex-credits-unlimited": "FALSE",
      }),
      updated,
      "other",
      3000,
    );

    expect(spent.extraUsage?.status).toBe("rejected");

    const partial = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({ "x-codex-credits-has-credits": "true" }),
      updated,
      "other",
      4000,
    );

    expect(partial.extraUsage).toMatchObject({
      status: "allowed",
      hasCredits: true,
      unlimited: null,
    });

    const unlimited = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-credits-has-credits": "false",
        "x-codex-credits-unlimited": "1",
      }),
      spent,
      "other",
      5000,
    );

    expect(unlimited.extraUsage?.status).toBe("allowed");
  });

  it("keeps restrictions through unrelated observations and clears them on explicit recovery", () => {
    const blocked = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
      }),
      emptyQuota(),
      "other",
      1000,
    );

    expect(blocked.usageRestriction?.reason).toBe(
      "workspace_owner_credits_depleted",
    );

    const headerRecovery = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-credits-has-credits": "true",
        "x-codex-credits-unlimited": "false",
      }),
      blocked,
      "other",
      1500,
    );

    expect(headerRecovery.usageRestriction).toBeNull();
    expect(headerRecovery.extraUsage?.status).toBe("allowed");

    const unrelated = codexQuotaFromUsage(
      ACCOUNT_ID,
      { rate_limit: { primary_window: { used_percent: 0 } } },
      blocked,
      2000,
    );

    expect(unrelated?.usageRestriction).toEqual(blocked.usageRestriction);

    const recovered = codexQuotaFromUsage(
      ACCOUNT_ID,
      { credits: { has_credits: true, unlimited: false } },
      blocked,
      3000,
    );

    expect(recovered?.usageRestriction).toBeNull();
    expect(recovered?.extraUsage?.status).toBe("allowed");

    const spending = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        spend_control: { reached: true },
        credits: { has_credits: true, unlimited: true },
      },
      emptyQuota(),
      4000,
    );

    if (spending === null) throw new Error("Expected spending restriction");
    expect(spending.usageRestriction?.reason).toBe("spend_control_reached");

    const reset = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        spend_control: { reached: false },
        credits: { has_credits: true, unlimited: true },
      },
      spending,
      5000,
    );

    expect(reset?.usageRestriction).toBeNull();
    expect(reset?.extraUsage?.status).toBe("allowed");
  });

  it("restricts only on workspace hard-stop reasons", () => {
    for (const reason of ["rate_limit_reached", "unknown", "future_reason"]) {
      expect(
        adapter.quotaFromHeaders(
          ACCOUNT_ID,
          new Headers({ "x-codex-rate-limit-reached-type": reason }),
          emptyQuota(),
          "other",
          1000,
        ).usageRestriction,
      ).toBeNull();
      expect(
        codexQuotaFromUsage(
          ACCOUNT_ID,
          { rate_limit_reached_type: { type: reason } },
          emptyQuota(),
          1000,
        )?.usageRestriction,
      ).toBeNull();
    }

    expect(
      codexQuotaFromUsage(
        ACCOUNT_ID,
        {
          rate_limit_reached_type: {
            type: "workspace_member_usage_limit_reached",
          },
        },
        emptyQuota(),
        1000,
      )?.usageRestriction,
    ).toEqual({
      reason: "workspace_member_usage_limit_reached",
      resetAt: null,
    });
  });
});

describe("codexQuotaFromUsage", () => {
  const hardStop = {
    reason: "workspace_owner_credits_depleted",
    resetAt: null,
  };

  it.each([
    {
      report: "current",
      reason: { type: hardStop.reason },
      previous: emptyQuota(),
    },
    {
      report: "previous",
      reason: undefined,
      previous: { ...emptyQuota(), usageRestriction: hardStop },
    },
  ])(
    "keeps a workspace hard stop from the $report report after a spending-cap reset",
    ({ reason, previous }) => {
      const capResetAt = 2_000;

      const quota = codexQuotaFromUsage(
        ACCOUNT_ID,
        {
          rate_limit: {
            allowed: true,
            primary_window: { used_percent: 0, limit_window_seconds: 604_800 },
          },
          credits: { has_credits: false, unlimited: false },
          rate_limit_reached_type: reason,
          spend_control: {
            reached: true,
            individual_limit: { remaining_percent: 0, reset_at: capResetAt },
          },
        },
        previous,
        1_000,
      );

      if (quota === null) throw new Error("Expected a Codex quota snapshot.");
      expect(
        isQuotaExhausted(quota, "other", 0.98, capResetAt * 1_000 + 1),
      ).toBe(true);
      expect(quota.usageRestriction).toEqual(hardStop);
    },
  );

  it("keeps a Pro account's single weekly window out of the Claude slots", () => {
    const quota = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        plan_type: "pro",
        rate_limit: {
          allowed: true,
          limit_reached: false,
          primary_window: {
            used_percent: 48,
            limit_window_seconds: 604_800,
            reset_after_seconds: 180_092,
            reset_at: 1_788_748_205,
          },
          secondary_window: null,
        },
      },
      emptyQuota(),
      1_000,
    );

    expect(quota).toMatchObject({
      fiveHourUtilization: null,
      sevenDayUtilization: null,
      familyWeekly: { fable: null, other: null },
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 10_080,
          utilization: 0.48,
          resetAt: 1_788_748_205_000,
          status: "allowed",
          source: "usage",
        },
      ],
    });
  });

  it("clears slots a pre-window adapter wrote for a Codex account", () => {
    const stale: AccountQuota = {
      ...emptyQuota(),
      fiveHourUtilization: 1,
      fiveHourStatus: "rejected",
      familyWeekly: {
        ...emptyQuota().familyWeekly,
        other: {
          utilization: 1,
          resetAt: null,
          status: "rejected",
          observedAt: 1,
          source: "header",
        },
      },
    };

    expect(isQuotaExhausted(stale, "other", 0.9, 2_000)).toBe(true);

    const refreshed = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        rate_limit: {
          primary_window: { used_percent: 10, limit_window_seconds: 604_800 },
        },
      },
      stale,
      2_000,
    );

    expect(refreshed).toMatchObject({
      fiveHourUtilization: null,
      fiveHourStatus: null,
      familyWeekly: { other: null },
    });

    if (refreshed === null) throw new Error("Expected a quota.");
    expect(isQuotaExhausted(refreshed, "other", 0.9, 2_000)).toBe(false);
  });

  it("returns null for a payload without rate limits", () => {
    expect(codexQuotaFromUsage(ACCOUNT_ID, {}, emptyQuota(), 1)).toBeNull();
  });

  it("allows included weekly capacity under a spending cap unless rate_limit.allowed is false", () => {
    const allowed = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        rate_limit: {
          allowed: null,
          primary_window: {
            used_percent: 15,
            limit_window_seconds: 604_800,
            reset_at: 4_102_444_800,
          },
        },
        credits: { has_credits: true, unlimited: false },
        spend_control: { reached: true },
      },
      emptyQuota(),
      1_000,
    );

    if (allowed === null) throw new Error("Expected a Codex quota snapshot.");
    expect(allowed.usageRestriction?.reason).toBe("spend_control_reached");
    expect(allowed.limitWindows[0]?.status).toBe("allowed");
    expect(isQuotaExhausted(allowed, "other", 0.98, 1_000)).toBe(false);

    const refused = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        rate_limit: {
          allowed: false,
          primary_window: {
            used_percent: 15,
            limit_window_seconds: 604_800,
            reset_at: 4_102_444_800,
          },
        },
        credits: { has_credits: true, unlimited: false },
        spend_control: { reached: true },
      },
      emptyQuota(),
      1_000,
    );

    if (refused === null) throw new Error("Expected a Codex quota snapshot.");
    expect(refused.limitWindows[0]?.status).toBe("rejected");
    expect(isQuotaExhausted(refused, "other", 0.98, 1_000)).toBe(true);
  });
});

describe("codex header quotas", () => {
  it.each(["", "NaN", "-1"])(
    "does not infer included allowance from invalid used percent %j",
    (value) => {
      const quota = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({
          "x-codex-primary-used-percent": value,
          "x-codex-primary-reset-after-seconds": "3600",
        }),
        emptyQuota(),
        "other",
        1_000,
      );

      expect(quota.limitWindows[0]).toMatchObject({
        utilization: null,
        status: null,
      });
    },
  );

  it.each([
    { allowed: false, limit_reached: false },
    { allowed: true, limit_reached: true },
  ])(
    "retains an explicit API rejection across inferred header updates %j",
    (flags) => {
      const payload = {
        rate_limit: {
          ...flags,
          primary_window: { used_percent: 13, reset_after_seconds: 3600 },
        },
      };

      const rejected = codexQuotaFromUsage(
        ACCOUNT_ID,
        payload,
        emptyQuota(),
        1_000,
      );

      if (rejected === null) throw new Error("Expected rejected usage.");
      expect(rejected.limitWindows[0]?.status).toBe("rejected");

      const fromHeaders = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({
          "x-codex-primary-used-percent": "14",
          "x-codex-primary-reset-after-seconds": "3600",
        }),
        rejected,
        "other",
        2_000,
      );

      expect(fromHeaders.limitWindows[0]?.status).toBe("rejected");

      const recovered = codexQuotaFromUsage(
        ACCOUNT_ID,
        {
          rate_limit: {
            ...payload.rate_limit,
            allowed: true,
            limit_reached: false,
          },
        },
        fromHeaders,
        3_000,
      );

      expect(recovered?.limitWindows[0]?.status).toBe("allowed");
    },
  );

  it("does not freshen old utilization with a reset-only header", () => {
    const previous = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        rate_limit: {
          primary_window: { used_percent: 13, reset_after_seconds: 3600 },
        },
      },
      emptyQuota(),
      1_000,
    );

    if (previous === null) throw new Error("Expected usage observation.");

    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({ "x-codex-primary-reset-after-seconds": "3600" }),
      previous,
      "other",
      62_000,
    );

    expect(quota.limitWindows[0]).toMatchObject({
      utilization: 0.13,
      status: "allowed",
      observedAt: 1_000,
    });
  });

  it("preserves an active hold, error and workspace restriction on quota headers", () => {
    const previous: AccountQuota = {
      ...emptyQuota(),
      heldUntil: 60_000,
      error: "Account unavailable",
      usageRestriction: { reason: "spend_control_reached", resetAt: null },
    };

    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-primary-used-percent": "13",
        "x-codex-primary-reset-after-seconds": "3600",
      }),
      previous,
      "other",
      1_000,
    );

    expect(quota).toMatchObject({
      heldUntil: 60_000,
      error: previous.error,
      usageRestriction: previous.usageRestriction,
    });
  });

  it.each(["primary", "secondary"] as const)(
    "honors a fresh over-limit %s header after the previous reset expires",
    (slot) => {
      const previous = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({
          [`x-codex-${slot}-used-percent`]: "25",
          [`x-codex-${slot}-reset-after-seconds`]: "1",
        }),
        emptyQuota(),
        "other",
        1_000,
      );

      const rejected = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({ [`x-codex-${slot}-over-limit`]: "true" }),
        previous,
        "other",
        3_000,
      );

      expect(isQuotaExhausted(rejected, "other", 0.98, 3_000)).toBe(true);
      expect(
        rejected.limitWindows.find((window) => window.slot === slot)?.resetAt,
      ).toBeNull();

      const recovered = codexQuotaFromUsage(
        ACCOUNT_ID,
        {
          rate_limit: {
            [`${slot}_window`]: { used_percent: 10, reset_after_seconds: 60 },
          },
        },
        rejected,
        4_000,
      );

      if (recovered === null) throw new Error("Expected refreshed usage.");
      expect(isQuotaExhausted(recovered, "other", 0.98, 4_000)).toBe(false);
    },
  );

  it("retains the reported window length when a later response omits it", () => {
    const fromUsage = codexQuotaFromUsage(
      ACCOUNT_ID,
      {
        rate_limit: {
          primary_window: { used_percent: 10, limit_window_seconds: 604_800 },
        },
      },
      emptyQuota(),
      1_000,
    );

    if (fromUsage === null) throw new Error("Expected a quota.");

    const rejected = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({ "x-codex-primary-used-percent": "100" }),
      fromUsage,
      "other",
      2_000,
    );

    expect(rejected.limitWindows).toEqual([
      {
        slot: "primary",
        windowMinutes: 10_080,
        utilization: 1,
        resetAt: null,
        status: "rejected",
        observedAt: 2_000,
        source: "header",
      },
    ]);
    expect(isQuotaExhausted(rejected, "other", 0.9, 2_000)).toBe(true);
    expect(isQuotaExhausted(fromUsage, "other", 0.9, 2_000)).toBe(false);
  });

  it.each([
    ["reset-at", "0"],
    ["reset-after-seconds", "0"],
  ])(
    "drops a placeholder secondary window with zero usage and %s %s",
    (header, value) => {
      const quota = adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers({
          "x-codex-primary-used-percent": "47",
          "x-codex-primary-window-minutes": "10080",
          "x-codex-primary-reset-at": "4102452000",
          "x-codex-secondary-used-percent": "0",
          [`x-codex-secondary-${header}`]: value,
        }),
        emptyQuota(),
        "other",
        5_000,
      );

      expect(quota.limitWindows.map((window) => window.slot)).toEqual([
        "primary",
      ]);
    },
  );

  it("clears a stored placeholder window when the headers repeat it", () => {
    const previous: AccountQuota = {
      ...emptyQuota(),
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 10_080,
          utilization: 0.47,
          resetAt: 4_102_452_000_000,
          status: null,
          observedAt: 1_000,
          source: "header",
        },
        {
          slot: "secondary",
          windowMinutes: null,
          utilization: 0,
          resetAt: 0,
          status: null,
          observedAt: 1_000,
          source: "header",
        },
      ],
    };

    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-primary-used-percent": "48",
        "x-codex-secondary-used-percent": "0",
        "x-codex-secondary-reset-at": "0",
      }),
      previous,
      "other",
      5_000,
    );

    expect(quota.limitWindows.map((window) => window.slot)).toEqual([
      "primary",
    ]);
  });

  it("keeps a zero-usage window that reports a length or a reset", () => {
    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-primary-used-percent": "0",
        "x-codex-primary-window-minutes": "300",
        "x-codex-secondary-used-percent": "0",
        "x-codex-secondary-reset-after-seconds": "60",
      }),
      emptyQuota(),
      "other",
      5_000,
    );

    expect(quota.limitWindows.map((window) => window.slot)).toEqual([
      "primary",
      "secondary",
    ]);
  });

  it("reads both windows and their lengths from response headers", () => {
    const quota = adapter.quotaFromHeaders(
      ACCOUNT_ID,
      new Headers({
        "x-codex-primary-used-percent": "25",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-after-seconds": "60",
        "x-codex-secondary-used-percent": "40",
        "x-codex-secondary-window-minutes": "10080",
        "x-codex-secondary-reset-at": "4102452000",
      }),
      emptyQuota(),
      "other",
      5_000,
    );

    expect(quota.limitWindows).toEqual([
      {
        slot: "primary",
        windowMinutes: 300,
        utilization: 0.25,
        resetAt: 65_000,
        status: "allowed",
        observedAt: 5_000,
        source: "header",
      },
      {
        slot: "secondary",
        windowMinutes: 10_080,
        utilization: 0.4,
        resetAt: 4_102_452_000_000,
        status: "allowed",
        observedAt: 5_000,
        source: "header",
      },
    ]);
    expect(
      adapter.quotaFromHeaders(
        ACCOUNT_ID,
        new Headers(),
        quota,
        "other",
        6_000,
      ),
    ).toBe(quota);
  });
});

describe("requestHeaders", () => {
  it("forwards Codex routing and lite-mode headers but drops downstream auth", () => {
    const headers = adapter.requestHeaders(
      new Headers({
        authorization: "Bearer downstream",
        "x-omnyo-account-pool-token": "machine-token",
        "x-codex-turn-state": "sticky",
        "x-openai-internal-codex-responses-lite": "true",
        "x-openai-internal-other": "dropped",
        "openai-beta": "responses=experimental",
        "content-type": "application/json",
      }),
      {
        id: ACCOUNT_ID,
        ownerUserId: "local-owner",
        audience: "personal",
        allowedUserIds: [],
        provider: "codex",
        kind: "oauth",
        label: "codex",
        email: null,
        accountUuid: null,
        codexAccountId: "chatgpt-account",
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 0,
        createdAt: 0,
        lastUsedAt: null,
        lastUsedHostId: null,
      },
      {
        kind: "oauth",
        accessToken: "upstream-token",
        refreshToken: "refresh",
        expiresAt: null,
      },
    );

    expect(Object.fromEntries(headers)).toEqual({
      authorization: "Bearer upstream-token",
      "chatgpt-account-id": "chatgpt-account",
      "content-type": "application/json",
      "openai-beta": "responses=experimental",
      "x-codex-turn-state": "sticky",
      "x-openai-internal-codex-responses-lite": "true",
    });
  });
});
