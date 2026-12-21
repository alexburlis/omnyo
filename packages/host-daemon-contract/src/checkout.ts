import { z } from "zod";

const githubName = /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[\w.][\w.-]{0,99}$/u;

const control = /[\x00-\x1f\x7f]/u;

export function githubRepositoryIdentity(remote: string | null): string | null {
  if (!remote || control.test(remote)) return null;

  const name =
    /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9._-]+\/[a-z0-9._-]+)\/?$/i
      .exec(remote)?.[1]
      ?.replace(/\.git$/i, "")
      .toLowerCase();

  return name && githubName.test(name) ? name : null;
}

function localPath(remote: string): string | null {
  let value = remote;

  if (remote.startsWith("file:///")) {
    if (/[?#]|%2f|%5c/iu.test(remote)) return null;

    try {
      value = decodeURIComponent(remote.slice("file://".length)).replace(
        /^\/([A-Za-z]:\/)/u,
        "$1",
      );
    } catch {
      return null;
    }
  }

  if (
    !/^(?:\/[^/]|[a-z]:[\\/])/iu.test(value) ||
    control.test(value) ||
    value.split(/[\\/]/u).some((part) => part === "." || part === "..")
  )
    return null;

  return /^[a-z]:[\\/]/iu.test(value) ? value.replaceAll("\\", "/") : value;
}

export function checkoutRemoteIdentity(remote: string | null): string | null {
  if (!remote || control.test(remote) || remote.length > 4096) return null;
  const github = githubRepositoryIdentity(remote);

  if (github) return "github:" + github;
  const local = localPath(remote);

  if (local) return "local:" + local;

  const network =
    /^(?:https?:\/\/|git:\/\/|ssh:\/\/(?:git@)?)([a-z\d.-]+)(?::(\d{1,5}))?\/([\w./-]+)$/iu.exec(
      remote,
    );

  const scp = /^git@([a-z\d.-]+):([\w./-]+)$/iu.exec(remote);
  const host = network?.[1] ?? scp?.[1];
  const repo = network?.[3] ?? scp?.[2];
  const port = network?.[2];

  if (
    !host ||
    !repo ||
    /^github\.com$/iu.test(host) ||
    host
      .split(".")
      .some((part) => !part || part.startsWith("-") || part.endsWith("-")) ||
    (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) ||
    repo
      .replace(/\/$/u, "")
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  )
    return null;

  return remote;
}

const identifier = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !control.test(value));

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);

const target = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !control.test(value));

const scope = {
  projectId: identifier,
  ownerUserId: identifier,
  generation: identifier,
  expectedRemote: z
    .string()
    .min(1)
    .max(4102)
    .refine((value) => {
      if (value.startsWith("github:")) return githubName.test(value.slice(7));

      return (
        checkoutRemoteIdentity(
          value.startsWith("local:") ? value.slice(6) : value,
        ) === value
      );
    }),
};

export const checkoutReservationSchema = z.strictObject({
  ...scope,
  fingerprint,
});

export const checkoutClaimCommandSchema = z.strictObject({
  type: z.literal("project.checkout_claim"),
  ...checkoutReservationSchema.shape,
  path: target,
  operationId: identifier,
  action: z.enum(["reserve", "release", "consume"]),
});

export const checkoutInspectionCommandSchema = z.strictObject({
  type: z.literal("project.inspect_checkout"),
  joinOperationId: identifier.optional(),
  ...scope,
  path: target,
  inputs: z
    .array(
      z.strictObject({
        path: target,
        entryKind: z.enum(["file", "directory"]),
        sizeBytes: z.number().int().nonnegative().optional(),
        sha256: fingerprint.optional(),
      }),
    )
    .max(128)
    .optional(),
});

const reference = { path: target, generation: identifier };

const count = z.number().int().nonnegative();

export const checkoutInspectionSchema = z.discriminatedUnion("state", [
  z.strictObject({ ...reference, state: z.literal("missing"), fingerprint }),
  z.strictObject({ ...reference, state: z.literal("empty"), fingerprint }),
  z.strictObject({
    ...reference,
    state: z.literal("running"),
    operationId: identifier,
  }),
  z.strictObject({
    ...reference,
    state: z.literal("ready"),
    fingerprint,
    head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
    branch: z
      .string()
      .min(1)
      .max(1024)
      .refine((value) => !control.test(value)),
    directoryIdentity: z.string().regex(/^\d+:\d+$/u),
    staged: count,
    unstaged: count,
    untracked: count,
    inputs: z.array(z.boolean()).max(128).optional(),
    receipt: identifier.optional(),
  }),
  z.strictObject({
    ...reference,
    state: z.literal("blocked"),
    reason: z.enum([
      "invalid_path",
      "unsafe_path",
      "access_denied",
      "occupied",
      "wrong_remote",
      "incomplete",
      "unsupported_layout",
      "locked",
      "unknown_writer",
      "conflict",
      "timeout",
      "io_error",
    ]),
  }),
]);

export type CheckoutInspection = z.infer<typeof checkoutInspectionSchema>;

export type CheckoutInspectionCommand = z.infer<
  typeof checkoutInspectionCommandSchema
>;

export type CheckoutClaimCommand = z.infer<typeof checkoutClaimCommandSchema>;

export type CheckoutReservation = z.infer<typeof checkoutReservationSchema>;
