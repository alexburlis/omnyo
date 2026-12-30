import {
  assertSendOutboxEmptyForOriginTransferV1,
  indexedDbSendOutboxProbe,
} from "./send-outbox/send-outbox-database";
import { isInsideNativeShell } from "./native-shell";
import { localAccess } from "./local-auth-prompt";

const prefix = "/_omnyo/auth/browser/v1/";

const visited = "#omnyo-checked";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const route =
  /^\/(?:projects\/[a-zA-Z0-9_-]+(?:\/threads\/thr_[a-zA-Z0-9_-]+)?\/?|threads\/thr_[a-zA-Z0-9_-]+\/?)?$/u;

export function localBrowser() {
  return (
    window.top === window &&
    window.omnyoDesktop === undefined &&
    !isInsideNativeShell() &&
    location.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(location.hostname)
  );
}

async function request(path: string, signal: AbortSignal, body?: unknown) {
  return fetch(prefix + path, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}

export async function checkBrowserSession(signal: AbortSignal) {
  const response = await request("session", signal);

  if (!response.ok) return null;

  if (!response.headers.get("content-type")?.includes("application/json"))
    return null;

  const data = (await response.json()) as {
    version?: unknown;
    authorized?: unknown;
    signedOut?: unknown;
  };

  if (
    data?.version !== 1 ||
    typeof data.authorized !== "boolean" ||
    typeof data.signedOut !== "boolean"
  )
    return null;

  return { authorized: data.authorized, signedOut: data.signedOut };
}

async function canLeaveAddress() {
  try {
    await assertSendOutboxEmptyForOriginTransferV1(indexedDbSendOutboxProbe);

    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);

        if (
          key &&
          /^(?:omnyo|bb)\.(?:promptbox\.contents|composer-submissions\.v1\.|pending-chats\.v1)/u.test(
            key,
          )
        ) {
          const value = storage.getItem(key);

          if (value && value !== "[]" && value !== "{}") return false;
        }
      }
    }

    return true;
  } catch {
    return false;
  }
}

export type Choice = { kind: "choice"; approval: boolean; message?: string };

export async function chooseBrowser(
  signal: AbortSignal,
): Promise<Choice | null> {
  const access = localAccess();

  if (access.kind === "ready") return null;

  if (!(await access.preserved)) throw new Error("storage");
  signal.throwIfAborted();

  if (!localBrowser()) return { kind: "choice", approval: false };
  const checked = location.hash === visited;
  const status = await checkBrowserSession(signal);
  signal.throwIfAborted();

  if (!status)
    return {
      kind: "choice",
      approval: false,
      message:
        "This server doesn’t support browser approval. Update the server or use Advanced.",
    };

  if (status.authorized) {
    location.reload();

    return null;
  }

  const choice: Choice = { kind: "choice", approval: true };

  if (checked)
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );

  if (
    checked ||
    status.signedOut ||
    access.kind !== "boot" ||
    location.hash ||
    location.search ||
    !route.test(location.pathname)
  )
    return choice;

  if (!(await canLeaveAddress()))
    return {
      ...choice,
      message:
        "Stay at this address to keep your drafts and waiting messages here.",
    };
  const response = await request("choose", signal, { path: location.pathname });

  if (!response.ok) return choice;
  const { id } = (await response.json()) as { id: string };

  if (!/^[a-f0-9]{64}$/u.test(id)) return choice;
  const destination = new URL(prefix + "visit", location.origin);
  destination.hostname =
    location.hostname === "localhost" ? "127.0.0.1" : "localhost";
  destination.searchParams.set("id", id);
  signal.throwIfAborted();
  location.replace(destination);

  return null;
}

export async function waitForApproval(
  signal: AbortSignal,
  waiting: (label: string) => void,
): Promise<string | null> {
  const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));

  const digest = hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );

  const response = await request("start", signal, { digest });

  if (response.status === 429)
    return "Too many requests. Wait 30 seconds and try again.";

  if (!response.ok)
    return "Couldn’t start a request. Check that the local server is running.";

  const { id, label } = (await response.json()) as {
    id: string;
    label: string;
  };

  if (!/^[a-f0-9]{64}$/u.test(id) || !/^[A-F0-9]{8}$/u.test(label))
    throw new Error("Invalid request");

  const cancel = () => {
    void request("cancel", AbortSignal.timeout(3000), { id, verifier }).catch(
      () => undefined,
    );
  };

  if (signal.aborted) {
    cancel();
    signal.throwIfAborted();
  }

  signal.addEventListener("abort", cancel, { once: true });

  try {
    const result = request("finish", signal, { id, verifier });
    waiting(label);
    const finish = await result;

    if (finish.ok) return null;

    if (finish.status === 410)
      return "The request expired. Start a new one when you’re ready.";

    if (finish.status === 403) return "Access was declined. You can try again.";

    return "Approval stopped. Start a new request.";
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
