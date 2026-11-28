import { access } from "node:fs/promises";
import { createServer } from "node:net";
import readline from "node:readline/promises";
import pc from "picocolors";

type Formatter = (value: string) => string;

interface ConfirmTypedWordArgs {
  renderIntro: () => void;
  word: string;
}

export interface PortAvailabilityCheck {
  label: string;
  port: number;
}

export const LOOPBACK_HOST = "127.0.0.1";

export function checkPortAvailable(
  check: PortAvailabilityCheck,
  prefix: string,
): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const server = createServer();

    const rejectWithPortError = (error: Error) => {
      rejectPromise(
        new Error(
          `${prefix} ${check.label} port ${check.port} is unavailable: ${error.message}`,
        ),
      );
    };

    server.once("error", rejectWithPortError);
    server.listen(check.port, LOOPBACK_HOST, () => {
      server.removeListener("error", rejectWithPortError);
      server.close((error) => {
        if (error) {
          rejectPromise(error);

          return;
        }

        resolvePromise();
      });
    });
  });
}

export async function resolveExistingRepoRoot(root: string): Promise<string> {
  await access(root);

  return root;
}

export const dim: Formatter = pc.dim;

export const bold: Formatter = pc.bold;

export const green: Formatter = pc.green;

export const cyan: Formatter = pc.cyan;

export const yellow: Formatter = pc.yellow;

export function log(icon: string, msg: string): void {
  process.stdout.write(`  ${icon}  ${msg}\n`);
}

export function endStep(icon: string, msg: string): void {
  if (process.stdout.isTTY) {
    process.stdout.write("\x1b[2K");
  }

  log(icon, msg);
}

export async function confirmTypedWord(
  args: ConfirmTypedWordArgs,
): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Interactive confirmation requires a TTY. Re-run with --yes to confirm.",
    );
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    args.renderIntro();

    const answer = await rl.question(
      `  ${dim("?")}  Type ${bold(`"${args.word}"`)} to continue: `,
    );

    return answer.trim() === args.word;
  } finally {
    rl.close();
  }
}
