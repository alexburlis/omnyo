import { spawn } from "node:child_process";
import { once } from "node:events";

const ordinaryModes = ["H 100644 ", "H 100755 ", "H 120000 "].map((mode) =>
  Buffer.from(mode),
);

function ordinary(data: Buffer, start: number, end: number) {
  return (
    end - start >= 9 &&
    ordinaryModes.some(
      (mode) =>
        data.compare(mode, 0, mode.length, start, start + mode.length) === 0,
    )
  );
}

/** Decode complete Git -z records so chunk boundaries never split a multibyte path. */
export async function readGitRecords(
  chunks: AsyncIterable<Buffer>,
  limit: number,
  visit: (record: string) => void,
  indexOnly = false,
) {
  let carry: Buffer = Buffer.alloc(0);
  let bytes = 0;

  for await (const chunk of chunks) {
    bytes += chunk.length;

    if (bytes > limit) throw new Error("Git listing exceeded its byte limit");
    let start = 0;

    for (
      let end = chunk.indexOf(0);
      end !== -1;
      end = chunk.indexOf(0, start)
    ) {
      if (carry.length) {
        const record = Buffer.concat([carry, chunk.subarray(0, end)]);

        if (!indexOnly || !ordinary(record, 0, record.length))
          visit(record.toString("utf8"));
        carry = Buffer.alloc(0);
      } else if (!indexOnly || !ordinary(chunk, start, end)) {
        visit(chunk.toString("utf8", start, end));
      }

      start = end + 1;
    }

    const tail = chunk.subarray(start);

    if (tail.length + carry.length > 1024 * 1024)
      throw new Error("Oversized Git record");
    carry = carry.length ? Buffer.concat([carry, tail]) : tail;
  }

  if (carry.length) throw new Error("Truncated Git listing");
}

export async function streamGitRecords(
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    signal: AbortSignal | undefined;
    timeout: number;
    maxBuffer: number;
  },
  visit: (record: string) => void,
  indexOnly: boolean,
) {
  const child = spawn("git", args, {
    env: options.env,
    signal: options.signal,
    timeout: options.timeout,
    stdio: ["ignore", "pipe", "ignore"],
  });

  const closed = once(child, "close");

  try {
    const [[code]] = await Promise.all([
      closed,
      readGitRecords(child.stdout, options.maxBuffer, visit, indexOnly),
    ]);

    if (code !== 0) throw new Error("Git listing failed or was interrupted");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}
