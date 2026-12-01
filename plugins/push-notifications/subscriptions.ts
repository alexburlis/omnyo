import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  pushSubscriptionSchema,
  type AddPushSubscriptionInput,
  type PushSubscription,
  type PushSubscriptionSummary,
} from "./contract.js";

const SUBSCRIPTION_KEY_PREFIX = "subscription:";

export interface PushSubscriptionStore {
  add(
    input: AddPushSubscriptionInput,
    userId?: string,
  ): Promise<{ id: string; created: boolean }>;
  list(userIds?: readonly string[]): Promise<PushSubscription[]>;
  listSummaries(userId?: string): Promise<PushSubscriptionSummary[]>;
  remove(id: string, userId?: string): Promise<boolean>;
  removeAllForUser(userId: string): Promise<number>;
}

export function createPushSubscriptionStore(
  api: PluginApi,
  options: { now?: () => number; createId?: () => string } = {},
): PushSubscriptionStore {
  const now = options.now ?? Date.now;
  const createId = options.createId ?? randomUUID;
  let mutationQueue: Promise<void> = Promise.resolve();

  async function readAll(): Promise<PushSubscription[]> {
    const keys = await api.storage.kv.list(SUBSCRIPTION_KEY_PREFIX);
    const subscriptions: PushSubscription[] = [];

    for (const key of keys) {
      const parsed = pushSubscriptionSchema.safeParse(
        await api.storage.kv.get<unknown>(key),
      );

      if (!parsed.success) {
        api.log.warn(
          `Ignored invalid push subscription row ${key.slice(SUBSCRIPTION_KEY_PREFIX.length)}`,
        );
        continue;
      }

      subscriptions.push(parsed.data);
    }

    return subscriptions.sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
  }

  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  return {
    add(input, userId = "local-owner") {
      return mutate(async () => {
        const subscriptions = await readAll();

        const existing = subscriptions.find(
          (subscription) =>
            subscription.userId === userId &&
            subscription.expoPushToken === input.expoPushToken,
        );

        const timestamp = now();

        if (existing) {
          const updated: PushSubscription = {
            ...existing,
            userId,
            deviceLabel: input.deviceLabel,
            platform: input.platform,
            lastSeenAt: Math.max(timestamp, existing.lastSeenAt),
          };

          await api.storage.kv.set(
            `${SUBSCRIPTION_KEY_PREFIX}${existing.id}`,
            updated,
          );

          return { id: existing.id, created: false };
        }

        const id = createId();

        const created: PushSubscription = {
          id,
          userId,
          expoPushToken: input.expoPushToken,
          platform: input.platform,
          deviceLabel: input.deviceLabel,
          createdAt: timestamp,
          lastSeenAt: timestamp,
        };

        await api.storage.kv.set(`${SUBSCRIPTION_KEY_PREFIX}${id}`, created);

        return { id, created: true };
      });
    },
    async list(userIds) {
      await mutationQueue;

      const all = await readAll();

      if (userIds === undefined) return all;
      const allowed = new Set(userIds);

      return all.filter((subscription) => allowed.has(subscription.userId));
    },
    async listSummaries(userId = "local-owner") {
      await mutationQueue;

      const subscriptions = (await readAll()).filter(
        (subscription) => subscription.userId === userId,
      );

      return subscriptions.map(({ expoPushToken, ...subscription }) => ({
        ...subscription,
        tokenSuffix: expoPushToken.slice(-6),
      }));
    },
    remove(id, userId = "local-owner") {
      return mutate(async () => {
        const existing = (await readAll()).some(
          (subscription) =>
            subscription.id === id && subscription.userId === userId,
        );

        if (!existing) return false;
        await api.storage.kv.delete(`${SUBSCRIPTION_KEY_PREFIX}${id}`);

        return true;
      });
    },
    removeAllForUser(userId) {
      return mutate(async () => {
        const matching = (await readAll()).filter(
          (subscription) => subscription.userId === userId,
        );

        for (const subscription of matching) {
          await api.storage.kv.delete(
            `${SUBSCRIPTION_KEY_PREFIX}${subscription.id}`,
          );
        }

        return matching.length;
      });
    },
  };
}
