import { z } from "zod";

export const pushPlatformSchema = z.enum(["ios", "android"]);

export const pushNotificationKindSchema = z.enum([
  "pending-interaction",
  "thread-error",
  "turn-finished",
]);

export const CHECK_STALE_NOTIFICATIONS_MAX_ITEMS = 200;

export const notificationStaleItemSchema = z
  .object({
    threadId: z.string().min(1),
    kind: pushNotificationKindSchema.nullable().optional(),
  })
  .strict();

export const notificationsStaleOutputSchema = z
  .object({
    stale: z.array(notificationStaleItemSchema),
  })
  .strict();

export const CLIENT_NOTIFICATION_DISMISS_CHANNEL =
  "omnyo-notification-dismiss-v1";

export const clientNotificationDismissSchema = z
  .object({
    threadId: z.string().min(1),
    kinds: z.array(pushNotificationKindSchema).optional(),
  })
  .strict();

export type PushNotificationKind = z.infer<typeof pushNotificationKindSchema>;

export type NotificationStaleItem = z.infer<typeof notificationStaleItemSchema>;

export type ClientNotificationDismiss = z.infer<
  typeof clientNotificationDismissSchema
>;

const EXPO_PUSH_TOKEN_MAX_LENGTH = 512;

const DEVICE_LABEL_MAX_LENGTH = 120;

export const pushSubscriptionInputSchema = z
  .object({
    expoPushToken: z.string().trim().min(1).max(EXPO_PUSH_TOKEN_MAX_LENGTH),
    platform: pushPlatformSchema,
    deviceLabel: z.string().trim().min(1).max(DEVICE_LABEL_MAX_LENGTH),
  })
  .strict();

export const pushSubscriptionRecordSchema = z
  .object({
    id: z.string().min(1),
    platform: pushPlatformSchema,
    deviceLabel: z.string().min(1).max(DEVICE_LABEL_MAX_LENGTH),
    createdAt: z.number().int().nonnegative(),
    lastSeenAt: z.number().int().nonnegative(),
    tokenSuffix: z.string().min(1).max(6),
  })
  .strict();

export const pushSubscriptionsListOutputSchema = z
  .object({
    subscriptions: z.array(pushSubscriptionRecordSchema),
  })
  .strict();

export const pushSubscriptionsAddOutputSchema = z
  .object({
    id: z.string().min(1),
    created: z.boolean(),
  })
  .strict();

export const pushSubscriptionsRemoveOutputSchema = z
  .object({ ok: z.literal(true) })
  .strict();

export type PushPlatform = z.infer<typeof pushPlatformSchema>;

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInputSchema>;

export type PushSubscriptionRecord = z.infer<
  typeof pushSubscriptionRecordSchema
>;

export interface PushSubscriptionRef {
  subscriptionId: string | null;
  expoPushToken: string;
  tokenSuffix: string;
}
