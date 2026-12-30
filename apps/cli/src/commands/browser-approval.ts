import { request } from "node:http";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { z } from "zod";
import {
  browserApprovalPath,
  browserNonce,
  browserDigest,
  signBrowserOperation,
  equalBrowserProof,
  type BrowserOwnerAction,
} from "@omnyo/config/local-auth";
import { CliExitError } from "../action.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);

const failure = () =>
  new CliExitError(
    "Could not verify this local server. Check the server address, data directory and version.",
    1,
  );

function localOrigin(base: string) {
  const url = new URL(base);

  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw failure();

  return "http://127.0.0.1" + (url.port ? ":" + url.port : "");
}

async function post(
  origin: string,
  operation: BrowserOwnerAction | "challenge",
  args: unknown,
): Promise<unknown> {
  const body = JSON.stringify(args);

  return new Promise((resolve, reject) => {
    const req = request(
      origin + browserApprovalPath + operation,
      {
        method: "POST",
        agent: false,
        signal: AbortSignal.timeout(6000),
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(failure());

          return;
        }

        let text = "";
        res.setEncoding("utf8");
        res.on("data", (part: string) => {
          text += part;

          if (text.length > 16384) res.destroy(failure());
        });
        res.on("error", () => reject(failure()));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(failure());
          }
        });
      },
    );

    req.on("error", () => reject(failure()));
    req.end(body);
  });
}

export async function browserOwnerRequest(
  base: string,
  token: string,
  operation: BrowserOwnerAction,
  args: unknown,
): Promise<unknown> {
  const origin = localOrigin(base);
  const payload = JSON.stringify(args);
  const client = browserNonce();
  const init = { client, operation, digest: browserDigest(payload) };

  const response = z
    .object({ nonce: digest, expires: z.number().int(), proof: digest })
    .strict()
    .safeParse(await post(origin, "challenge", init));

  if (!response.success) throw failure();
  const { nonce, expires, proof } = response.data;
  const challenge = { ...init, nonce, origin, expires };

  if (
    expires <= Date.now() ||
    expires > Date.now() + 10000 ||
    !equalBrowserProof(
      proof,
      signBrowserOperation(token, "challenge", challenge),
    )
  )
    throw failure();

  const data = z
    .object({ result: z.string(), proof: digest })
    .strict()
    .safeParse(
      await post(origin, operation, {
        nonce,
        payload,
        proof: signBrowserOperation(token, "request", challenge),
      }),
    );

  if (
    !data.success ||
    !equalBrowserProof(
      data.data.proof,
      signBrowserOperation(token, "response", challenge, data.data.result),
    )
  )
    throw failure();

  return JSON.parse(data.data.result) as unknown;
}

const listing = z
  .array(
    z
      .object({
        id: digest,
        label: z.string().regex(/^[A-F0-9]{8}$/u),
        origin: z.string(),
        expires: z.number().int(),
      })
      .strict(),
  )
  .max(32);

export async function approveBrowser(base: string, token: string) {
  if (!stdin.isTTY || !stdout.isTTY)
    throw new CliExitError(
      "Run omnyo auth approve in an interactive Terminal on the server Mac.",
      1,
    );

  const result = listing.safeParse(
    await browserOwnerRequest(base, token, "pending", {}),
  );

  if (!result.success) throw failure();

  const rows = result.data.filter(
    (r) =>
      r.expires > Date.now() && localOrigin(r.origin) === localOrigin(base),
  );

  if (!rows.length)
    throw new CliExitError(
      "No waiting browsers. Choose Continue on this Mac in the browser first.",
      1,
    );
  const rl = createInterface({ input: stdin, output: stdout });

  try {
    rows.forEach((r, i) =>
      stdout.write(
        `${i + 1}. ${r.label}   ${r.origin}   ${Math.ceil((r.expires - Date.now()) / 1000)}s left\n`,
      ),
    );

    const index =
      rows.length === 1
        ? 0
        : Number(
            await rl.question(
              "Choose the matching request number (Enter cancels): ",
            ),
          ) - 1;

    const row = rows[index];

    if (!row) throw new CliExitError("No request selected.", 1);

    const answer = await rl.question(
      `Allow ${row.label} at ${row.origin} to access chats and run commands on this computer? Only approve a matching tab you opened. [y/N] `,
    );

    const allow = /^y(es)?$/iu.test(answer.trim());

    const decision = await browserOwnerRequest(base, token, "decide", {
      id: row.id,
      allow,
    });

    if (decision !== "recorded")
      throw new CliExitError(
        "Request expired or cancelled. Start again in the browser.",
        1,
      );
    stdout.write(allow ? "Approved. Return to your browser.\n" : "Declined.\n");
  } finally {
    rl.close();
  }
}
