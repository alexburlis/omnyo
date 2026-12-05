import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";

export function requirePoolActor(
  context: ExperimentalPluginRpcHandlerContext,
): string {
  const user = context.experimental_callerUser;

  if (!user?.userId)
    throw new Error("Account Pooler requires an authenticated account owner.");

  return user.userId;
}

export function requirePoolOwner(
  context: ExperimentalPluginRpcHandlerContext,
): void {
  if (
    context.experimental_callerUser?.userId !== "local-owner" ||
    context.experimental_callerUser.role !== "owner"
  )
    throw new Error(
      "Account Pooler requires the account owner's authenticated session.",
    );
}
