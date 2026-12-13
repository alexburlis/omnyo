import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  useRpc,
  useRealtime,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { z } from "zod";
import type { Choice } from "../bot-suggestion-contract.js";
import type { discoveryContract } from "./owner.js";
import { DiscoveryPanel } from "./review.js";

type Result = z.infer<typeof discoveryContract.botDiscovery.output>;

type Screen = Extract<Result, { state: "ready" | "unavailable" }>;

function Current({ choice }: { choice: Choice }) {
  const { project, name: _name, ...target } = choice;
  const rpc = useRpc<typeof discoveryContract>();
  const nav = experimental_useAppNavigate();
  const [screen, set] = useState<Screen>();
  const [failed, fail] = useState(false);
  const ticket = useRef(0);

  async function reload() {
    const seq = ++ticket.current;
    set(undefined);
    fail(false);

    try {
      const next = await rpc.call("botDiscovery", {
        command: "view",
        target,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });

      if (seq !== ticket.current) return;

      if (next.state !== "ready" && next.state !== "unavailable")
        throw new Error("Refresh the current scope.");
      set(next);
    } catch {
      if (seq === ticket.current) fail(true);
    }
  }

  const load = useEffectEvent(reload);

  const invalidate = useEffectEvent(() => {
    ticket.current++;
  });

  useEffect(() => {
    void load();

    return invalidate;
  }, []);
  useRealtime("bot-discovery-changed", () => void reload());
  const [help, guide] = useState(false);

  const refresh = (
    <Button
      variant="outline"
      className="min-h-7 pointer-coarse:min-h-11"
      onClick={() => void reload()}
    >
      Refresh discovery
    </Button>
  );

  if (failed)
    return (
      <p role="status">
        Couldn’t load the routine. Verify your owner access. {refresh}
      </p>
    );

  if (!screen) return <p role="status">Checking access…</p>;

  const access = (
    <p role="status">
      Connect a GitHub watch for background checks or link a Work project in{" "}
      {project}. {refresh}
    </p>
  );

  if (screen.state === "unavailable") return access;

  return (
    <>
      <DiscoveryPanel
        {...screen}
        checkAccess={() => guide(true)}
        openRun={(id) =>
          nav.experimental_navigateToPath?.(
            "/threads/" + encodeURIComponent(id),
          )
        }
        once={async (mandate) => {
          const response = await rpc.call("botDiscovery", {
            target,
            command: "once",
            mandate,
            requestId: crypto.randomUUID(),
          });

          if (response.state !== "once") throw new Error("Access changed.");

          return response.result;
        }}
        review={async (change, mandate) => {
          const response = await rpc.call("botDiscovery", {
            target,
            command: "review",
            change,
            mandate,
          });

          if (response.state !== "review")
            throw new Error("Refresh the review.");

          return response.proposal;
        }}
        apply={async (proposal, weeklyKey) => {
          const response = await rpc.call("botDiscovery", {
            target,
            command: "apply",
            change: proposal.change,
            mandate: proposal.mandate,
            proof: proposal.key,
            weeklyKey,
          });

          if (response.state !== "saved")
            throw new Error("Refresh the saved routine.");
          await reload();
        }}
      />
      {help ? access : refresh}
    </>
  );
}

export function Discovery({ choice }: { choice: Choice }) {
  const [open, show] = useState(false);

  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary className="min-h-7 pointer-coarse:min-h-11 cursor-pointer">
        Discovery · {choice.name}
      </summary>
      {open && <Current choice={choice} />}
    </details>
  );
}
