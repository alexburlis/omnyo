import { it, expect } from "vitest";
import { mkdtemp, realpath, writeFile, rm, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { inspectTranscript } from "./native-transcript.js";

it.each(["codex", "claude-code"] as const)(
  "checks the %s prefix before importing a complete terminal exchange",
  async (provider) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "native-transcript-")),
    );

    try {
      const nativeId = randomUUID();
      const file = join(root, nativeId + ".jsonl");
      const marker = randomUUID();
      const account = "owner@example.test";

      const meta = {
        id: nativeId,
        sessionId: nativeId,
        cwd: root,
        accountEmail: account,
        marker,
      };

      const source =
        JSON.stringify(
          provider === "codex" ? { type: "session_meta", payload: meta } : meta,
        ) + "\n";

      await writeFile(file, source);

      const command = {
        provider,
        nativeId,
        sourceId: nativeId,
        workspaceContext: { workspacePath: root },
        from: null,
      };

      const original = await inspectTranscript(file, command, account, "0.0.1");
      expect(original.turns).toEqual([]);
      const disposable = join(root, "fixture.cjs");
      await writeFile(
        disposable,
        [
          'const fs=require("node:fs");',
          "const [provider,file,marker,id,cwd,fork]=process.argv.slice(2);",
          'const source=fs.readFileSync(file,"utf8");',
          "if(source.split(marker).length!==2)process.exit(2);",
          "if(fork)fs.writeFileSync(fork,source);",
          'for(const role of ["user","assistant"]){',
          ' const message={role,content:role+" exchange"};',
          ' const data=provider==="codex"?{type:"response_item",payload:message}:{message,sessionId:id,cwd};',
          ' fs.appendFileSync(fork||file,JSON.stringify({...data,timestamp:"2026-01-01T10:00:00Z"})+"\\n");',
          "}",
        ].join("\n"),
      );
      const argv = [disposable, provider, file, marker, nativeId, root];
      const forkId = randomUUID();
      const fork = join(root, forkId + ".jsonl");
      execFileSync(
        process.execPath,
        [disposable, provider, file, marker, forkId, root, fork],
        { timeout: 5000 },
      );

      const branch = inspectTranscript(
        fork,
        { ...command, nativeId: forkId, from: original.boundary },
        account,
        "0.0.1",
      );

      if (provider === "claude-code")
        expect(await branch).toMatchObject({
          accountDigest: original.accountDigest,
          turns: [{ userText: "user exchange" }],
        });
      else await expect(branch).rejects.toThrow();
      await expect(
        inspectTranscript(
          fork,
          {
            ...command,
            nativeId: forkId,
            sourceId: forkId,
            from: original.boundary,
          },
          account,
          "0.0.1",
        ),
      ).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe(source);
      expect((await readFile(fork, "utf8")).split(marker)).toHaveLength(2);
      execFileSync(process.execPath, argv, { timeout: 5000 });

      const next = await inspectTranscript(
        file,
        { ...command, from: original.boundary },
        account,
        "0.0.1",
      );

      expect(next.turns).toHaveLength(1);
      expect(next.turns[0]?.assistantText).toBe("assistant exchange");
      expect(
        (
          await inspectTranscript(
            file,
            { ...command, from: next.boundary },
            account,
            "0.0.1",
          )
        ).turns,
      ).toEqual([]);
      await expect(
        inspectTranscript(file, command, "other@example.test", "0.0.1"),
      ).rejects.toThrow();
      await writeFile(file, source.replace(marker, randomUUID()));
      await expect(
        inspectTranscript(
          file,
          { ...command, from: original.boundary },
          account,
          "0.0.1",
        ),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
