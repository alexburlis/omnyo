import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
  symlink,
  access,
} from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { resolveProdDataDir } from "@omnyo/config/runtime";
import { withFileLock } from "@omnyo/config/file-lock";
import { mutateManagedJsonFile } from "@omnyo/config/managed-json-file";
import { z } from "zod";

const serverUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);

    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  });

const bootstrapSchema = z.strictObject({
  hostId: z.string().min(1),
  serverUrl: serverUrlSchema,
  headers: z.record(z.string(), z.string()).optional(),
  credential: z.string().min(1),
  expiresAt: z.number().finite().positive(),
  reconnect: z.literal(true).optional(),
  dataDir: z.string().min(1).optional(),
});

const configSchema = z.looseObject({
  serverUrl: serverUrlSchema.optional(),
  serverHeaders: z.record(z.string(), z.string()).optional(),
});

const authSchema = z.object({
  hostId: z.string().min(1),
  hostKey: z.string().min(1),
});

function normalizeUrl(value: string): string {
  const url = new URL(value);

  if (url.hostname === "localhost") url.hostname = "127.0.0.1";

  return url.href.replace(/\/+$/u, "");
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw new Error("Could not read machine identity state");
  }
}

async function atomicWrite(path: string, value: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function reservePort(dataDir: string): Promise<void> {
  const path = join(dataDir, "host-daemon-port");

  if ((await readOptional(path)) !== null) return;
  const server = createServer();

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();

    if (address === null || typeof address === "string")
      throw new Error("Could not choose a machine daemon port");
    await atomicWrite(path, `${address.port}\n`);
  } finally {
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export interface MachineEnrollmentOptions {
  bootstrapFile?: string;
  bootstrapEnv?: string;
}

export async function enrollMachine(
  options: MachineEnrollmentOptions,
  runtime: {
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    fetchFn?: typeof fetch;
  } = {},
): Promise<{ hostId: string }> {
  const env = runtime.env ?? process.env;

  if (Boolean(options.bootstrapFile) === Boolean(options.bootstrapEnv))
    throw new Error(
      "Specify exactly one of --bootstrap-file or --bootstrap-env",
    );
  let input: string;

  if (options.bootstrapEnv) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(options.bootstrapEnv))
      throw new Error("Invalid bootstrap environment variable name");
    const value = env[options.bootstrapEnv];

    if (!value) throw new Error("Bootstrap environment variable is empty");
    input = value;
    delete env[options.bootstrapEnv];
  } else {
    const value = await readOptional(options.bootstrapFile!);

    if (value === null) throw new Error("Bootstrap file was not found");
    input = value;
  }

  let bootstrap: z.infer<typeof bootstrapSchema>;

  try {
    bootstrap = bootstrapSchema.parse(JSON.parse(input));
  } catch {
    throw new Error("Invalid machine enrollment bootstrap");
  }

  const home = runtime.homeDir ?? homedir();

  const dataDir = resolve(
    env.OMNYO_DATA_DIR ??
      bootstrap.dataDir ??
      join(
        home,
        ".omnyo-machines",
        new URL(bootstrap.serverUrl).host.replace(/[^a-zA-Z0-9.-]/gu, "-"),
      ),
  );

  if (
    dataDir === resolve(resolveProdDataDir({ homeDir: home })) &&
    (await readOptional(join(dataDir, "host-id")))?.trim() !== bootstrap.hostId
  )
    throw new Error(
      "Machine enrollment cannot use the default Omnyo data directory",
    );
  await mkdir(dataDir, { recursive: true, mode: 0o700 });

  return withFileLock({
    path: join(dataDir, ".machine-enrollment.lock"),
    timeoutMs: 5000,
    work: () =>
      exchangeEnrollment(dataDir, bootstrap, env, runtime.fetchFn ?? fetch),
  });
}

async function exchangeEnrollment(
  dataDir: string,
  bootstrap: z.infer<typeof bootstrapSchema>,
  env: NodeJS.ProcessEnv,
  fetchFn: typeof fetch,
): Promise<{ hostId: string }> {
  const serverUrl = normalizeUrl(bootstrap.serverUrl);
  let config: z.infer<typeof configSchema>;
  let auth: z.infer<typeof authSchema> | null;

  try {
    config = configSchema.parse(
      JSON.parse((await readOptional(join(dataDir, "config.json"))) ?? "{}"),
    );
    const rawAuth = await readOptional(join(dataDir, "auth.json"));
    auth = rawAuth === null ? null : authSchema.parse(JSON.parse(rawAuth));
  } catch {
    throw new Error("Invalid persisted machine identity");
  }

  const persistedId = (await readOptional(join(dataDir, "host-id")))?.trim();

  const previousId = auth?.hostId ?? persistedId;
  const replacing = Boolean(previousId && previousId !== bootstrap.hostId);

  if (
    (auth && persistedId && auth.hostId !== persistedId) ||
    (replacing && (bootstrap.reconnect || !config.serverUrl)) ||
    (config.serverUrl && normalizeUrl(config.serverUrl) !== serverUrl)
  )
    throw new Error("Refusing to overwrite a different machine identity");

  async function prepareRuntime(): Promise<void> {
    await reservePort(dataDir);
    const launcher = join(dataDir, "npm", "bin", "omnyo-app");

    try {
      await access(launcher);
    } catch {
      const result = await promisify(execFile)(
        "sh",
        ["-c", "command -v omnyo-app"],
        { env },
      ).catch(() => null);

      if (result?.stdout.trim()) {
        await mkdir(join(dataDir, "npm", "bin"), { recursive: true });
        await symlink(result.stdout.trim(), launcher);
      }
    }
  }

  if (auth && !config.serverUrl)
    throw new Error("Persisted machine server identity is missing");

  if (!auth && bootstrap.reconnect && persistedId !== bootstrap.hostId)
    throw new Error(
      `Machine ${bootstrap.hostId} is not installed in ${dataDir} on this computer; run the command on the computer where it runs`,
    );

  if (bootstrap.expiresAt <= Date.now()) {
    if (auth && !replacing && !bootstrap.reconnect)
      return { hostId: auth.hostId };
    throw new Error("Machine enrollment bootstrap has expired");
  }

  const signal = AbortSignal.timeout(60_000);
  const configPath = join(dataDir, "config.json");

  const saveConfig = () =>
    mutateManagedJsonFile({
      path: configPath,
      read: async () =>
        configSchema.parse(
          JSON.parse((await readOptional(configPath)) ?? "{}"),
        ),
      mutate: (current) => {
        if (
          current.serverUrl &&
          normalizeUrl(current.serverUrl) !== serverUrl
        ) {
          throw new Error("Refusing to overwrite a different machine identity");
        }

        const next: z.infer<typeof configSchema> = {
          ...current,
          serverUrl,
          serverHeaders: bootstrap.headers,
        };

        delete next.machineCredential;
        delete next.connectMachineId;

        return next;
      },
    });

  if (!auth && !replacing) await saveConfig();

  if (!persistedId && !replacing)
    await atomicWrite(join(dataDir, "host-id"), `${bootstrap.hostId}\n`);
  await prepareRuntime();
  let enrolled: z.infer<typeof authSchema>;

  try {
    const response = await fetchFn(
      new URL("/internal/hosts/enroll", serverUrl),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bootstrap.credential}`,
          ...bootstrap.headers,
        },
        body: JSON.stringify({
          hostId: bootstrap.hostId,
          hostName: hostname(),
        }),
        signal,
      },
    );

    if (response.status !== 201) throw new Error();
    enrolled = authSchema.parse(await response.json());
  } catch {
    throw new Error("Could not exchange machine enrollment credential");
  }

  if (enrolled.hostId !== bootstrap.hostId)
    throw new Error("Enrollment returned a different machine identity");

  if (auth || replacing) await saveConfig();
  const idPath = join(dataDir, "host-id");

  if (replacing) await atomicWrite(idPath, enrolled.hostId + "\n");

  try {
    await atomicWrite(
      join(dataDir, "auth.json"),
      `${JSON.stringify(enrolled)}\n`,
    );
  } catch (error) {
    if (replacing) {
      if (persistedId) await atomicWrite(idPath, persistedId + "\n");
      else await rm(idPath);
    }

    throw error;
  }

  return { hostId: enrolled.hostId };
}
