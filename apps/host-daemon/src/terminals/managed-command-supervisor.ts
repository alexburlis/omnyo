import { spawnPortableProcess } from "@omnyo/process-utils";

export interface ManagedCommandRequest {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

process.once("disconnect", () => {
  if (process.platform !== "win32") process.kill(-process.pid, "SIGKILL");
  process.exit(1);
});

process.once("message", (request: ManagedCommandRequest) => {
  const child = spawnPortableProcess({
    ...request,
    detached: false,
    stdio: ["ignore", "inherit", "inherit"],
  });

  child.once("error", () => {
    process.stderr.write("Managed command failed to start.\n", () =>
      process.exit(127),
    );
  });
  child.once("exit", (code) => {
    process.send?.(code ?? 1, () => process.exit(code ?? 1));
  });
});
