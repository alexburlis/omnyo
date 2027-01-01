import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  isAntigravityLoginUrl,
  type AntigravityLoginRequest,
  type AntigravityLoginResult,
} from "@omnyo/domain";
import {
  hasInteractiveWindowsSession,
  resolveExecutable,
  sanitizeInheritedChildProcessEnv,
} from "@omnyo/process-utils";

type Respond = (result: AntigravityLoginResult) => void;

type Attempt = {
  id: string;
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  child?: ChildProcessWithoutNullStreams;
  timer?: NodeJS.Timeout;
  respond?: Respond;
};

const challengeTtl = 5 * 60_000;

const maxOutput = 32 * 1024;

/** AGY owns OAuth and credential storage. Only the validated URL leaves its pipes. */
export class AntigravityLogin {
  private active?: Attempt;
  private disposed = false;

  get waiting(): boolean {
    return this.active !== undefined && !this.active.respond;
  }

  async handle(
    request: AntigravityLoginRequest,
    shellPath?: string,
  ): Promise<AntigravityLoginResult> {
    if (this.disposed) return { status: "unavailable" };

    const active = this.active;

    if (request.action === "start") {
      if (active) return { status: "busy" };

      try {
        const cwd = homedir();

        const env = sanitizeInheritedChildProcessEnv({
          env: process.env,
          shellPath,
        });

        const executable = resolveExecutable("agy", { cwd, env });

        if (
          !executable ||
          !isAbsolute(executable) ||
          (process.platform === "win32" && !/\\agy\.exe$/iu.test(executable))
        )
          return { status: "unavailable" };

        return await new Promise<AntigravityLoginResult>((respond) => {
          const attempt = {
            id: request.attemptId,
            cwd,
            env,
            executable,
            respond,
          };

          this.active = attempt;
          void hasInteractiveWindowsSession().then((allowed) => {
            if (this.active !== attempt) return;

            if (!allowed)
              return this.finish(attempt, "interactive_session_required");
            this.launch(attempt, "status");
          });
        });
      } catch {
        return { status: "unavailable" };
      }
    }

    if (!active || active.id !== request.attemptId)
      return { status: "expired" };

    if (request.action === "submit") {
      if (active.respond || !active.child) return { status: "busy" };

      const input = active.child.stdin;

      return new Promise((respond) => {
        active.respond = respond;
        this.setDeadline(active, 15_000);

        try {
          input.end(request.code + "\n");
        } catch {
          this.finish(active, "unavailable");
        }
      });
    }

    this.finish(active, "cancelled");

    return { status: "cancelled" };
  }

  cancel(): void {
    if (this.active) this.finish(this.active, "cancelled");
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private setDeadline(attempt: Attempt, ms: number) {
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(
      () => this.finish(attempt, "unavailable"),
      ms,
    ).unref();
  }

  private finish(
    attempt: Attempt,
    status: Exclude<AntigravityLoginResult["status"], "challenge">,
  ) {
    if (this.active !== attempt) return;
    this.active = undefined;
    clearTimeout(attempt.timer);
    attempt.child?.kill("SIGKILL");
    attempt.respond?.({ status });
  }

  private launch(attempt: Attempt, step: "status" | "login" | "verify") {
    const login = step === "login";

    try {
      const child = spawn(
        attempt.executable,
        ["login", login ? "--no-browser" : "--status"],
        {
          cwd: attempt.cwd,
          env: attempt.env,
          windowsHide: true,
          stdio: "pipe",
        },
      );

      attempt.child = child;
      this.setDeadline(attempt, login ? 12_000 : 8_000);
      const current = () => this.active === attempt && attempt.child === child;

      const fail = () => {
        if (current()) this.finish(attempt, "unavailable");
      };

      child.on("error", fail);
      child.stdin.on("error", fail);
      let challenged = false;
      let buffer = "";

      for (const stream of [child.stdout, child.stderr]) {
        stream.on("error", fail);

        if (!login) {
          stream.resume();
          continue;
        }

        stream.setEncoding("utf8").on("data", (chunk: string) => {
          if (!current() || challenged) return;

          if (buffer.length + chunk.length > maxOutput) return fail();
          buffer += chunk;

          // SAFETY: A line break may be followed by wrapped query fields in another chunk.
          const url = stripVTControlCharacters(buffer)
            .replace(/\r?\n[ \t]*(?=&[a-z_]+=)/giu, "")
            .match(
              /(?:^|\s)(https:\/\/\S+)(?=\s+[^&\s]|[ \t]*\r?\n[ \t]*\r?\n)/u,
            )?.[1];

          if (!url) return;

          if (!isAntigravityLoginUrl(url)) return fail();
          challenged = true;
          buffer = "";
          this.setDeadline(attempt, challengeTtl);
          attempt.respond?.({ status: "challenge", url });
          attempt.respond = undefined;
        });
      }

      child.once("close", (code) => {
        if (!current()) return;
        attempt.child = undefined;

        if (login) {
          if (!challenged || !attempt.respond)
            return this.finish(attempt, "unavailable");

          if (code === 0) this.launch(attempt, "verify");
          else this.finish(attempt, code === null ? "unavailable" : "failed");
        } else if (code === 0) {
          this.finish(attempt, "ready");
        } else if (code === 1 && step === "status") {
          this.launch(attempt, "login");
        } else {
          this.finish(attempt, "unavailable");
        }
      });
    } catch {
      this.finish(attempt, "unavailable");
    }
  }
}
