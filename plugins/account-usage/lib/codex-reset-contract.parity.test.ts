import { describe, expect, it } from "vitest";
import {
  codexRedeemResetInputSchema as poolRedeemInputSchema,
  codexRedeemResetSchema as poolRedeemOutputSchema,
  codexResetCreditsInputSchema as poolCreditsInputSchema,
  codexResetCreditsSchema as poolCreditsOutputSchema,
} from "../../account-pool/src/codex-reset-contract.ts";
import {
  codexRedeemResetInputSchema as usageRedeemInputSchema,
  codexRedeemResetSchema as usageRedeemOutputSchema,
  codexResetCreditsInputSchema as usageCreditsInputSchema,
  codexResetCreditsSchema as usageCreditsOutputSchema,
} from "./codex-reset-contract.ts";

const VALID_UUID = "11111111-1111-4111-8111-111111111111";

const OTHER_UUID = "22222222-2222-4222-8222-222222222222";

describe("codex reset contract parity with account-pool", () => {
  it("matches credits input acceptance and rejection exactly", () => {
    const cases: unknown[] = [
      { accountId: VALID_UUID },
      { accountId: "not-a-uuid" },
      { accountId: VALID_UUID, extra: true },
      {},
      null,
    ];

    for (const candidate of cases) {
      expect(usageCreditsInputSchema.safeParse(candidate).success).toBe(
        poolCreditsInputSchema.safeParse(candidate).success,
      );
    }
  });

  it("matches credits output acceptance and rejection exactly", () => {
    const valid = {
      accountId: VALID_UUID,
      availableCount: 2,
      credits: [
        {
          id: "credit:1",
          status: "available",
          expiresAt: "2026-12-01T00:00:00Z",
        },
        {
          id: "credit:2",
          status: "available",
          expiresAt: null,
        },
      ],
      fetchedAt: 1_792_000_000_000,
    };

    const cases: unknown[] = [
      valid,
      { ...valid, availableCount: -1 },
      { ...valid, availableCount: 10_001 },
      {
        ...valid,
        credits: [{ id: "bad\nid", status: "available", expiresAt: null }],
      },
      {
        ...valid,
        credits: [{ id: "credit:1", status: "bad\x00", expiresAt: null }],
      },
      {
        ...valid,
        credits: [
          {
            id: "credit:1",
            status: "available",
            expiresAt: "2026-12-01",
          },
        ],
      },
      { ...valid, extra: 1 },
      { ...valid, fetchedAt: -1 },
    ];

    for (const candidate of cases) {
      expect(usageCreditsOutputSchema.safeParse(candidate).success).toBe(
        poolCreditsOutputSchema.safeParse(candidate).success,
      );
    }
  });

  it("matches redeem output acceptance and rejection exactly", () => {
    const cases: unknown[] = [
      { accountId: VALID_UUID, code: "reset", usageRefreshError: null },
      {
        accountId: VALID_UUID,
        code: "already_redeemed",
        usageRefreshError: "refresh failed",
      },
      { accountId: VALID_UUID, code: "no_credit", usageRefreshError: null },
      {
        accountId: VALID_UUID,
        code: "nothing_to_reset",
        usageRefreshError: null,
      },
      { accountId: VALID_UUID, code: "unknown_code", usageRefreshError: null },
      {
        accountId: VALID_UUID,
        code: "reset",
        usageRefreshError: "x".repeat(257),
      },
      {
        accountId: VALID_UUID,
        code: "reset",
        usageRefreshError: null,
        extra: true,
      },
    ];

    for (const candidate of cases) {
      expect(usageRedeemOutputSchema.safeParse(candidate).success).toBe(
        poolRedeemOutputSchema.safeParse(candidate).success,
      );
    }
  });

  it("forwards only redeem inputs accepted by account-pool", () => {
    const valid = {
      accountId: VALID_UUID,
      creditId: "credit:1",
      redeemRequestId: OTHER_UUID,
      confirmed: true as const,
    };

    const parsed = usageRedeemInputSchema.parse(valid);

    expect(
      poolRedeemInputSchema.safeParse({
        accountId: parsed.accountId,
        creditId: parsed.creditId,
        redeemRequestId: parsed.redeemRequestId,
      }).success,
    ).toBe(true);

    for (const invalidCreditId of ["", "x".repeat(257), "bad\x1f"]) {
      expect(
        usageRedeemInputSchema.safeParse({
          ...valid,
          creditId: invalidCreditId,
        }).success,
      ).toBe(false);
      expect(
        poolRedeemInputSchema.safeParse({
          accountId: VALID_UUID,
          creditId: invalidCreditId,
          redeemRequestId: OTHER_UUID,
        }).success,
      ).toBe(false);
    }
  });
});
