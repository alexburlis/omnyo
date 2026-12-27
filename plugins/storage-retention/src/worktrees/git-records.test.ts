import { expect, it } from "vitest";
import { readGitRecords, streamGitRecords } from "./git-records.js";

async function* chunks(data: Buffer, split: number) {
  yield data.subarray(0, split);
  yield data.subarray(split);
}

it("keeps all exceptional index records across every raw byte boundary", async () => {
  const flags = [
    "H 100644",
    "H 100755",
    "H 120000",
    "H 160000",
    "S 100644",
    "h 100755",
    "s 120000",
    "h 160000",
  ];

  const records = flags.map(
    (flag, i) => flag + " " + "a".repeat(40) + " 0\tü\n\t" + i,
  );

  const bytes = Buffer.from(records.join("\0") + "\0");

  for (let i = 0; i <= bytes.length; i++) {
    const seen: string[] = [];
    await readGitRecords(
      chunks(bytes, i),
      bytes.length,
      (record) => seen.push(record),
      true,
    );
    expect(seen).toEqual(records.slice(3));
  }
});

it("keeps plain paths and rejects partial, failed or excessive listings", async () => {
  const bytes = Buffer.from("H 100644 file\0");
  const seen: string[] = [];
  await readGitRecords(chunks(bytes, 3), bytes.length, (record) =>
    seen.push(record),
  );
  expect(seen).toEqual(["H 100644 file"]);
  await expect(
    readGitRecords(chunks(bytes, 3), bytes.length - 1, () => {}),
  ).rejects.toThrow("byte limit");
  await expect(
    readGitRecords(chunks(bytes.subarray(0, -1), 3), bytes.length, () => {}),
  ).rejects.toThrow("Truncated");
  await expect(
    streamGitRecords(
      ["ls-files", "--invalid-option-for-test"],
      { env: process.env, timeout: 5000, signal: undefined, maxBuffer: 100 },
      () => {},
      false,
    ),
  ).rejects.toThrow();
});
