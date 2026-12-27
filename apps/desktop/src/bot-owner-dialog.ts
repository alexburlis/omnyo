import type { ChildProcess } from "node:child_process";
import type { MessageBoxOptions } from "electron";
import {
  botOwnerCancel,
  botOwnerRequest,
} from "@omnyo/config/bot-owner-dialog";

export function attachBotOwnerDialog(
  runtime: ChildProcess,
  show: (options: MessageBoxOptions) => Promise<number>,
): void {
  let active: { nonce: string; controller: AbortController } | null = null;
  runtime.once("disconnect", () => active?.controller.abort());

  runtime.on("message", async (message: unknown) => {
    const cancellation = botOwnerCancel.safeParse(message);

    if (cancellation.success && cancellation.data.nonce === active?.nonce) {
      active.controller.abort();
      active = null;

      return;
    }

    const parsed = botOwnerRequest.safeParse(message);

    if (!parsed.success) return;

    const { challenge, nonce } = parsed.data;
    const { installationId, account, device, id, expiresAt } = challenge;
    const remaining = expiresAt - Date.now();
    let allowed = false;

    if (active === null && remaining > 0 && remaining <= 300_000) {
      const current = new AbortController();
      active = { nonce, controller: current };
      const timer = setTimeout(() => current.abort(), remaining);

      try {
        const action = challenge.scriptAction;

        const scriptLabel =
          action &&
          {
            approve: "Allow & start",
            decline: "Decline request",
            revoke: "Revoke access",
          }[action];

        const response = await show({
          type: "question",
          title: scriptLabel ? "Omnyo · Automation" : "Omnyo · Bot access",
          message: scriptLabel
            ? `Confirm “${scriptLabel}” for this automation?`
            : `Allow ${device} to manage bots?`,
          detail: [
            `Account  ${account}`,
            `Installation  ${installationId}`,
            `Only allow if code ${id.slice(0, 8)} matches the request you started.`,
            `This five-minute request expires at ${new Date(expiresAt).toLocaleTimeString()}.`,
            scriptLabel
              ? "This applies only to the matching automation request."
              : "For up to seven days, this session can manage bot profiles, connections and permissions, review work and approve other devices. This does not start a bot or approve a release.",
          ].join("\n\n"),
          buttons: scriptLabel
            ? ["Cancel", scriptLabel]
            : ["Decline", "Allow bot administration"],
          cancelId: 0,
          defaultId: 0,
          signal: current.signal,
        });

        allowed =
          response === 1 && !current.signal.aborted && Date.now() < expiresAt;
      } catch {
        allowed = false;
      } finally {
        clearTimeout(timer);

        if (active?.nonce === nonce) active = null;
      }
    }

    if (runtime.connected) {
      runtime.send(
        { channel: "omnyo-bot-owner/decision", nonce, allowed },
        (error) => {
          if (error && runtime.connected) runtime.disconnect();
        },
      );
    }
  });
}
