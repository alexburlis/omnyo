import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, lt, ne, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { authApiKeys, authUsers, type DbConnection } from "@omnyo/db";
import {
  readOrCreateSecretFile,
  type SecretVault,
} from "./secret-storage/index.js";
import { z } from "zod";
import type { ServerLogger } from "../types.js";
import { runSerialized } from "./lib/async-deduper.js";
import { AUTH_SECRET_FILE_NAME } from "./system/server-vault.js";

export const DAEMON_ENROLL_CONFIG_ID = "daemon-enroll";

export const DAEMON_HOST_CONFIG_ID = "daemon-host";

export const DAEMON_HOST_KEY_PREFIX = "omnyodh_";

const ENROLL_KEY_TTL_SECONDS = 60 * 15;

const DAEMON_KEY_CACHE_TTL_MS = 30_000;

const INVALID_DAEMON_KEY_CACHE_TTL_MS = 60_000;

const DAEMON_KEY_CACHE_MAX_ENTRIES = 1024;

const MACHINE_AUTH_SYSTEM_USER_ID = "omnyo-machine-auth-system-user";

const LEGACY_MACHINE_AUTH_SYSTEM_USER_ID_V1 = "bb-machine-auth-system-user";

const MACHINE_AUTH_SYSTEM_USER_EMAIL = "machine-auth@omnyo.internal";

const LEGACY_MACHINE_AUTH_SYSTEM_USER_EMAIL_V1 = "machine-auth@bb.internal";

const MACHINE_AUTH_SYSTEM_USER_NAME = "Machine Auth System";

const machineAuthSchema = {
  apikey: authApiKeys,
  user: authUsers,
};

const currentMachineCredentialMetadataSchema = z
  .object({
    hostId: z.string().min(1),
    enrollSource: z
      .enum(["loopback", "public-multi-machine", "reconnect"])
      .optional(),
    ownerUserId: z.string().min(1).optional(),
  })
  .strict();

const legacyMachineCredentialMetadataSchema = z
  .object({
    hostId: z.string().min(1),
    hostType: z.literal("persistent"),
    enrollSource: z.enum(["loopback", "public-multi-machine"]).optional(),
  })
  .strict()
  .transform(({ hostId, enrollSource }) => ({
    hostId,
    ...(enrollSource === undefined ? {} : { enrollSource }),
    ownerUserId: undefined as string | undefined,
  }));

const machineCredentialMetadataSchema = z.union([
  currentMachineCredentialMetadataSchema,
  legacyMachineCredentialMetadataSchema,
]);

type MachineCredentialMetadata = z.infer<
  typeof machineCredentialMetadataSchema
>;

interface IssueHostEnrollKeyArgs {
  hostId: string;
  enrollSource: "loopback" | "public-multi-machine" | "reconnect";
  ownerUserId?: string;
}

interface RevokeHostAuthKeysArgs {
  hostId: string;
}

interface IssueDaemonHostKeyArgs {
  hostId: string;
}

interface IssueHostEnrollKeyResult {
  expiresAt: number;
  key: string;
}

export interface EnrollHostArgs {
  hostId: string;
  token: string;
}

export interface EnrollHostResult {
  hostKey: string;
  metadata: MachineCredentialMetadata;
}

interface VerifyMachineKeyResult {
  keyId: string;
  metadata: MachineCredentialMetadata;
}

interface CreateDaemonHostKeyResult {
  key: string;
  keyId: string;
}

interface CreateMachineAuthServiceArgs {
  db: DbConnection;
  logger: ServerLogger;
  vault: SecretVault;
}

export interface MachineAuthService {
  ensureReady(): Promise<void>;
  enrollHost(args: EnrollHostArgs): Promise<EnrollHostResult | null>;
  issueDaemonHostKey(args: IssueDaemonHostKeyArgs): Promise<string>;
  issueHostEnrollKey(
    args: IssueHostEnrollKeyArgs,
  ): Promise<IssueHostEnrollKeyResult>;
  pruneExpiredKeys(): Promise<void>;
  revokeHostAuthKeys(args: RevokeHostAuthKeysArgs): Promise<void>;
  revokeHostEnrollKeys(args: RevokeHostAuthKeysArgs): Promise<void>;
  verifyDaemonHostKey(token: string): Promise<VerifyMachineKeyResult | null>;
}

interface ApiKeyVerificationArgs {
  configId: string;
  token: string;
}

interface ApiKeyVerificationResult {
  keyId: string;
  metadata: MachineCredentialMetadata;
  expiresAtMs: number | null;
  cacheable: boolean;
}

function parseCredentialMetadata(
  raw: unknown,
): MachineCredentialMetadata | null {
  const parsed = machineCredentialMetadataSchema.safeParse(raw);

  return parsed.success ? parsed.data : null;
}

async function readOrCreateAuthSecret(vault: SecretVault): Promise<string> {
  return readOrCreateSecretFile(vault, {
    bytes: 32,
    encoding: "hex",
    fileName: AUTH_SECRET_FILE_NAME,
  });
}

export async function createMachineAuthService(
  args: CreateMachineAuthServiceArgs,
): Promise<MachineAuthService> {
  const secret = await readOrCreateAuthSecret(args.vault);

  const auth = betterAuth({
    baseURL: "http://localhost",
    secret,
    database: drizzleAdapter(args.db, {
      provider: "sqlite",
      schema: machineAuthSchema,
    }),
    advanced: { database: { validateSchema: false } },
    plugins: [
      apiKey([
        {
          configId: DAEMON_ENROLL_CONFIG_ID,
          defaultPrefix: "omnyode_",
          enableMetadata: true,
          keyExpiration: {
            defaultExpiresIn: ENROLL_KEY_TTL_SECONDS,
          },
          references: "user",
          requireName: false,
        },
        {
          configId: DAEMON_HOST_CONFIG_ID,
          defaultPrefix: DAEMON_HOST_KEY_PREFIX,
          enableMetadata: true,
          references: "user",
          requireName: false,
        },
      ]),
    ],
  });

  let readyPromise: Promise<string> | null = null;
  const hostOperations = new Map<string, Promise<unknown>>();

  const daemonKeyCache = new Map<
    string,
    { result: ApiKeyVerificationResult; validUntilMs: number }
  >();

  const invalidDaemonKeyCache = new Map<string, number>();

  const pendingDaemonVerifications = new Set<Set<string>>();

  function cacheInvalidDaemonKey(cacheKey: string, nowMs: number): void {
    invalidDaemonKeyCache.delete(cacheKey);
    invalidDaemonKeyCache.set(
      cacheKey,
      nowMs + INVALID_DAEMON_KEY_CACHE_TTL_MS,
    );

    while (invalidDaemonKeyCache.size > DAEMON_KEY_CACHE_MAX_ENTRIES) {
      const oldest = invalidDaemonKeyCache.keys().next();

      if (!oldest.done) invalidDaemonKeyCache.delete(oldest.value);
    }
  }

  function invalidateDaemonHostKeys(hostId: string): void {
    for (const invalidatedHosts of pendingDaemonVerifications) {
      invalidatedHosts.add(hostId);
    }

    for (const [key, entry] of daemonKeyCache) {
      if (entry.result.metadata.hostId === hostId) daemonKeyCache.delete(key);
    }
  }

  function ensureSystemUser(): string {
    return args.db.transaction((db) => {
      const users = db
        .select()
        .from(authUsers)
        .where(
          or(
            inArray(authUsers.id, [
              MACHINE_AUTH_SYSTEM_USER_ID,
              LEGACY_MACHINE_AUTH_SYSTEM_USER_ID_V1,
            ]),
            inArray(authUsers.email, [
              MACHINE_AUTH_SYSTEM_USER_EMAIL,
              LEGACY_MACHINE_AUTH_SYSTEM_USER_EMAIL_V1,
            ]),
          ),
        )
        .all();

      const existing = users[0];

      if (
        users.length > 1 ||
        (existing !== undefined &&
          existing.id !== MACHINE_AUTH_SYSTEM_USER_ID &&
          existing.id !== LEGACY_MACHINE_AUTH_SYSTEM_USER_ID_V1)
      ) {
        throw new Error(
          "Machine authentication principal collision; refusing to merge identities",
        );
      }

      const now = new Date();

      if (existing !== undefined) {
        if (
          existing.email !== MACHINE_AUTH_SYSTEM_USER_EMAIL ||
          existing.name !== MACHINE_AUTH_SYSTEM_USER_NAME
        ) {
          db.update(authUsers)
            .set({
              email: MACHINE_AUTH_SYSTEM_USER_EMAIL,
              name: MACHINE_AUTH_SYSTEM_USER_NAME,
              updatedAt: now,
            })
            .where(eq(authUsers.id, existing.id))
            .run();
        }

        return existing.id;
      }

      db.insert(authUsers)
        .values({
          id: MACHINE_AUTH_SYSTEM_USER_ID,
          name: MACHINE_AUTH_SYSTEM_USER_NAME,
          email: MACHINE_AUTH_SYSTEM_USER_EMAIL,
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      return MACHINE_AUTH_SYSTEM_USER_ID;
    });
  }

  async function systemUserId(): Promise<string> {
    if (!readyPromise) {
      readyPromise = Promise.resolve()
        .then(ensureSystemUser)
        .catch((error) => {
          readyPromise = null;
          throw error;
        });
    }

    return readyPromise;
  }

  async function ensureReady(): Promise<void> {
    await systemUserId();
  }

  async function verifyKey(
    verifyArgs: ApiKeyVerificationArgs,
  ): Promise<ApiKeyVerificationResult | null> {
    await ensureReady();

    const result = await auth.api.verifyApiKey({
      body: {
        configId: verifyArgs.configId,
        key: verifyArgs.token,
      },
    });

    if (!result.valid || !result.key || !result.key.enabled) {
      return null;
    }

    const metadata = parseCredentialMetadata(result.key.metadata);

    if (!metadata) {
      args.logger.warn(
        { configId: verifyArgs.configId, keyId: result.key.id },
        "Machine auth key metadata is missing required fields",
      );

      return null;
    }

    return {
      keyId: result.key.id,
      metadata,
      expiresAtMs: result.key.expiresAt?.getTime() ?? null,
      cacheable:
        result.key.rateLimitEnabled === false &&
        result.key.remaining === null &&
        result.key.refillAmount === null &&
        result.key.refillInterval === null,
    };
  }

  async function createDaemonHostKey(
    metadata: MachineCredentialMetadata,
  ): Promise<CreateDaemonHostKeyResult> {
    await ensureReady();

    const created = await auth.api.createApiKey({
      body: {
        configId: DAEMON_HOST_CONFIG_ID,
        metadata,
        rateLimitEnabled: false,
        userId: await systemUserId(),
      },
    });

    invalidDaemonKeyCache.clear();

    return {
      key: created.key,
      keyId: created.id,
    };
  }

  async function disableActiveKeysForHost(
    configId: string,
    hostId: string,
    preserveKeyId?: string,
  ): Promise<void> {
    await ensureReady();

    if (configId === DAEMON_HOST_CONFIG_ID) invalidateDaemonHostKeys(hostId);
    await args.db
      .update(authApiKeys)
      .set({
        enabled: false,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(authApiKeys.configId, configId),
          eq(authApiKeys.enabled, true),
          preserveKeyId === undefined
            ? undefined
            : ne(authApiKeys.id, preserveKeyId),
          sql`json_extract(${authApiKeys.metadata}, '$.hostId') = ${hostId}`,
        ),
      )
      .run();
  }

  async function pruneExpiredKeys(): Promise<void> {
    await ensureReady();
    await args.db
      .delete(authApiKeys)
      .where(
        and(
          inArray(authApiKeys.configId, [
            DAEMON_ENROLL_CONFIG_ID,
            DAEMON_HOST_CONFIG_ID,
          ]),
          isNotNull(authApiKeys.expiresAt),
          lt(authApiKeys.expiresAt, new Date()),
        ),
      )
      .run();
  }

  return {
    async ensureReady(): Promise<void> {
      await ensureReady();
    },
    async enrollHost({
      hostId,
      token,
    }: EnrollHostArgs): Promise<EnrollHostResult | null> {
      return runSerialized(hostOperations, hostId, async () => {
        const verified = await verifyKey({
          configId: DAEMON_ENROLL_CONFIG_ID,
          token,
        });

        if (!verified) {
          return null;
        }

        if (verified.metadata.hostId !== hostId) {
          return null;
        }

        const hostMetadata: MachineCredentialMetadata = {
          hostId: verified.metadata.hostId,
          ...(verified.metadata.ownerUserId === undefined
            ? {}
            : { ownerUserId: verified.metadata.ownerUserId }),
        };

        const hostKey = await createDaemonHostKey(hostMetadata);
        await disableActiveKeysForHost(
          DAEMON_HOST_CONFIG_ID,
          hostMetadata.hostId,
          hostKey.keyId,
        );

        return {
          hostKey: hostKey.key,
          metadata: hostMetadata,
        };
      });
    },
    async issueDaemonHostKey({
      hostId,
    }: IssueDaemonHostKeyArgs): Promise<string> {
      return runSerialized(hostOperations, hostId, async () => {
        const created = await createDaemonHostKey({ hostId });

        return created.key;
      });
    },
    async issueHostEnrollKey({
      enrollSource,
      hostId,
      ownerUserId,
    }: IssueHostEnrollKeyArgs): Promise<IssueHostEnrollKeyResult> {
      return runSerialized(hostOperations, hostId, async () => {
        await ensureReady();

        const metadata = {
          enrollSource,
          hostId,
          ...(ownerUserId === undefined ? {} : { ownerUserId }),
        };

        await disableActiveKeysForHost(DAEMON_ENROLL_CONFIG_ID, hostId);

        const created = await auth.api.createApiKey({
          body: {
            configId: DAEMON_ENROLL_CONFIG_ID,
            metadata,
            remaining: 1,
            rateLimitEnabled: false,
            userId: await systemUserId(),
          },
        });

        if (!created.expiresAt) {
          throw new Error("Machine enroll key is missing an expiration time");
        }

        return {
          expiresAt: created.expiresAt.getTime(),
          key: created.key,
        };
      });
    },
    async pruneExpiredKeys(): Promise<void> {
      await pruneExpiredKeys();
    },
    async revokeHostEnrollKeys({
      hostId,
    }: RevokeHostAuthKeysArgs): Promise<void> {
      await runSerialized(hostOperations, hostId, () =>
        disableActiveKeysForHost(DAEMON_ENROLL_CONFIG_ID, hostId),
      );
    },
    async revokeHostAuthKeys({
      hostId,
    }: RevokeHostAuthKeysArgs): Promise<void> {
      await runSerialized(hostOperations, hostId, async () => {
        await disableActiveKeysForHost(DAEMON_ENROLL_CONFIG_ID, hostId);
        await disableActiveKeysForHost(DAEMON_HOST_CONFIG_ID, hostId);
      });
    },
    async verifyDaemonHostKey(
      token: string,
    ): Promise<VerifyMachineKeyResult | null> {
      const cacheKey = createHash("sha256").update(token).digest("hex");
      const startedAt = Date.now();
      const cached = daemonKeyCache.get(cacheKey);

      if (cached && startedAt < cached.validUntilMs) {
        daemonKeyCache.delete(cacheKey);
        daemonKeyCache.set(cacheKey, cached);

        return {
          keyId: cached.result.keyId,
          metadata: { ...cached.result.metadata },
        };
      }

      daemonKeyCache.delete(cacheKey);

      const invalidUntilMs = invalidDaemonKeyCache.get(cacheKey);

      if (invalidUntilMs !== undefined && startedAt < invalidUntilMs) {
        invalidDaemonKeyCache.delete(cacheKey);
        invalidDaemonKeyCache.set(cacheKey, invalidUntilMs);

        return null;
      }

      invalidDaemonKeyCache.delete(cacheKey);

      const invalidatedHosts = new Set<string>();
      pendingDaemonVerifications.add(invalidatedHosts);

      try {
        const result = await verifyKey({
          configId: DAEMON_HOST_CONFIG_ID,
          token,
        });

        if (!result) {
          cacheInvalidDaemonKey(cacheKey, Date.now());

          return null;
        }

        if (
          invalidatedHosts.has(result.metadata.hostId) ||
          (result.expiresAtMs !== null && Date.now() >= result.expiresAtMs)
        ) {
          return null;
        }

        const validUntilMs = Math.min(
          startedAt + DAEMON_KEY_CACHE_TTL_MS,
          result.expiresAtMs ?? Infinity,
        );

        if (result.cacheable && Date.now() < validUntilMs) {
          daemonKeyCache.delete(cacheKey);
          daemonKeyCache.set(cacheKey, { result, validUntilMs });

          while (daemonKeyCache.size > DAEMON_KEY_CACHE_MAX_ENTRIES) {
            const oldest = daemonKeyCache.keys().next();

            if (!oldest.done) daemonKeyCache.delete(oldest.value);
          }
        }

        return { keyId: result.keyId, metadata: { ...result.metadata } };
      } finally {
        pendingDaemonVerifications.delete(invalidatedHosts);
      }
    },
  };
}
