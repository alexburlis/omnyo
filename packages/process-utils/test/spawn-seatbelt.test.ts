import http from "node:http";
import { once } from "node:events";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createDarwinSandboxEnvironment,
  createDarwinSeatbeltProfile,
  spawnPortableOutputProcess,
  spawnPortableProcess,
  type DarwinSeatbeltSandbox,
} from "../src/spawn.js";

function fixture(proxyUrl = "http://localhost:49159"): {
  root: string;
  sandbox: DarwinSeatbeltSandbox;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omnyo-seatbelt-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const [homePath, tmpPath, workspacePath] = ["home", "tmp", "workspace"].map(
    (name) => {
      const path = join(root, name);
      mkdirSync(path);

      return path;
    },
  );

  if (!homePath || !tmpPath || !workspacePath)
    throw new Error("Missing test fixture path");

  return {
    root,
    sandbox: {
      kind: "darwin-seatbelt",
      provisionedRootPath: root,
      homePath,
      tmpPath,
      workspacePath,
      proxyUrl,
      readOnlyPaths: [],
    },
  };
}

async function run(sandbox: DarwinSeatbeltSandbox, script: string) {
  const child = spawnPortableOutputProcess({
    command: "/bin/sh",
    args: ["-c", script],
    sandbox,
  });

  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
  child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
  const [code, signal] = await once(child, "close");

  return {
    code,
    signal,
    stdout: Buffer.concat(stdout).toString(),
    stderr: Buffer.concat(stderr).toString(),
  };
}

describe.skipIf(process.platform === "win32")("Darwin Seatbelt launch", () => {
  it("scrubs ambient capabilities and forces private run directories", () => {
    const { sandbox } = fixture();

    const env = createDarwinSandboxEnvironment({
      sandbox,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: "/foreign-home",
        TMPDIR: "/foreign-tmp",
        SSH_AUTH_SOCK: "/foreign-socket",
        GH_TOKEN: "fixture",
        AWS_PROFILE: "fixture",
        OP_SESSION: "fixture",
        NODE_OPTIONS: "--require=foreign",
        OMNYO_DATA_DIR: "/foreign-data",
        OMNYO_SERVER_URL: "http://example.test",
        OMNYO_RUN_TOKEN: "synthetic-run-token",
      },
    });

    expect(env.HOME).toBe(sandbox.homePath);
    expect(env.TMPDIR).toBe(`${sandbox.tmpPath}/`);
    expect(env.OMNYO_SERVER_URL).toBe(sandbox.proxyUrl);
    expect(env.OMNYO_AGENT_ISOLATION_MODE).toBe("sandboxed");
    expect(env.OMNYO_RUN_TOKEN).toBe("synthetic-run-token");

    for (const name of [
      "SSH_AUTH_SOCK",
      "GH_TOKEN",
      "AWS_PROFILE",
      "OP_SESSION",
      "NODE_OPTIONS",
      "OMNYO_DATA_DIR",
    ])
      expect(env[name]).toBeUndefined();
  });

  it("rejects a broad root and non-loopback network grant", () => {
    const { sandbox } = fixture();
    expect(() =>
      createDarwinSeatbeltProfile({ ...sandbox, workspacePath: "/" }),
    ).toThrow("filesystem root");
    expect(() =>
      createDarwinSeatbeltProfile({
        ...sandbox,
        proxyUrl: "https://example.test",
      }),
    ).toThrow("explicit loopback");
    expect(() =>
      createDarwinSeatbeltProfile({
        ...sandbox,
        provisionedRootPath: homedir(),
      }),
    ).toThrow("provisioned run root");
    expect(() =>
      createDarwinSeatbeltProfile({ ...sandbox, readOnlyPaths: [homedir()] }),
    ).toThrow("home roots");
    expect(createDarwinSeatbeltProfile(sandbox)).toContain("(deny default)");
    expect(createDarwinSeatbeltProfile(sandbox)).toContain(
      join(userInfo().homedir, ".omnyo"),
    );
    expect(createDarwinSeatbeltProfile(sandbox)).toContain(
      join(userInfo().homedir, ".ssh"),
    );
  });

  it("requires a private provisioned root", () => {
    const { root, sandbox } = fixture();
    chmodSync(root, 0o755);
    expect(() => createDarwinSeatbeltProfile(sandbox)).toThrow(
      "private provisioned run root",
    );
    chmodSync(root, 0o700);
  });

  it.runIf(process.platform === "darwin")(
    "rejects inherited file descriptors and IPC before execution",
    () => {
      const { sandbox } = fixture();

      for (const stdio of [
        "inherit",
        [0, 1, 2],
        ["pipe", "pipe", "pipe", "ipc"],
      ] as const) {
        expect(() =>
          spawnPortableProcess({
            command: "/usr/bin/true",
            args: [],
            sandbox,
            stdio: typeof stdio === "string" ? stdio : [...stdio],
          }),
        ).toThrow("cannot inherit host descriptors");
      }
    },
  );

  it.runIf(process.platform === "darwin")(
    "enforces file isolation, descendants and symlink escape denial natively",
    async () => {
      const { root, sandbox } = fixture();
      const privatePath = join(root, "host-private");
      writeFileSync(privatePath, "synthetic-private-fixture");

      const protectedFixtures = [
        "host/.ssh/private-fixture",
        "host/.omnyo/app.db",
        "host/.config/gh/hosts-fixture",
        "host/Library/Keychains/keychain-fixture",
        "coworker/workspace/private-fixture",
      ].map((name) => {
        const path = join(root, name);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, "synthetic-private-fixture");

        return path;
      });

      symlinkSync(privatePath, join(sandbox.workspacePath, "escape"));

      const result = await run(
        sandbox,
        [
          'printf allowed > "$HOME/result" || exit 11',
          'printf allowed > "$TMPDIR/result" || exit 12',
          "printf allowed > ./result || exit 13",
          '/bin/cat "$HOME/result" || exit 14',
          "/bin/cat ./escape >/dev/null 2>&1 && exit 15",
          `/bin/cat ${JSON.stringify(privatePath)} >/dev/null 2>&1 && exit 16`,
          `/bin/sh -c '/bin/cat ${JSON.stringify(privatePath)} >/dev/null 2>&1' && exit 17`,
          `printf denied > ${JSON.stringify(privatePath)} 2>/dev/null && exit 18`,
          ...protectedFixtures.map(
            (path) =>
              `/bin/cat ${JSON.stringify(path)} >/dev/null 2>&1 && exit 19`,
          ),
          "exit 0",
        ].join("\n"),
      );

      expect(result.code, `${result.signal}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toBe("allowed");
    },
  );

  it.runIf(process.platform === "darwin")(
    "allows only the assigned proxy and blocks another loopback service natively",
    async () => {
      const proxy = http.createServer((_request, response) =>
        response.end("proxy-fixture"),
      );

      const control = http.createServer((_request, response) =>
        response.end("host-fixture"),
      );

      await Promise.all([
        new Promise<void>((resolve) => proxy.listen(0, "localhost", resolve)),
        new Promise<void>((resolve) => control.listen(0, "localhost", resolve)),
      ]);
      onTestFinished(async () => {
        await Promise.all([
          new Promise<void>((resolve) => proxy.close(() => resolve())),
          new Promise<void>((resolve) => control.close(() => resolve())),
        ]);
      });
      const proxyAddress = proxy.address();
      const controlAddress = control.address();

      if (
        typeof proxyAddress !== "object" ||
        !proxyAddress ||
        typeof controlAddress !== "object" ||
        !controlAddress
      )
        throw new Error("Missing test listeners");
      const proxyUrl = `http://localhost:${proxyAddress.port}`;
      const { sandbox } = fixture(proxyUrl);

      const result = await run(
        sandbox,
        `/usr/bin/curl --noproxy '*' -fsS --max-time 2 ${proxyUrl} || exit 21\n/usr/bin/curl --noproxy '*' -fsS --max-time 2 http://localhost:${controlAddress.port} >/dev/null 2>&1 && exit 22\nexit 0`,
      );

      expect(result.code, `${result.signal}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toBe("proxy-fixture");
    },
  );
});
