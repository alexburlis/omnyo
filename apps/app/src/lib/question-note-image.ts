import { joinHostPath } from "@omnyo/domain";
import { fileToBase64 } from "./file-to-base64";
import { createRandomUuid } from "./random-uuid";
import { sdk } from "./sdk";

export async function saveQuestionNoteImage(
  threadId: string,
  file: File,
): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");

  if (file.size > 25 * 1024 * 1024)
    throw new Error("Choose an image under 25 MiB.");

  const { hostId, storageRootPath } = await sdk.threads.storageLocation({
    threadId,
  });

  const name =
    file.name.replace(/[^a-zA-Z0-9._-]/gu, "_").slice(-100) || "image";

  const path = joinHostPath({
    rootPath: storageRootPath,
    relativePath: `answer-images/${createRandomUuid()}-${name}`,
  });

  if (!path) throw new Error("Couldn’t resolve the image path.");
  await sdk.files.mkdir({ hostId, path: storageRootPath, recursive: true });

  const result = await sdk.files.write({
    hostId,
    rootPath: storageRootPath,
    path,
    content: await fileToBase64(file),
    contentEncoding: "base64",
    expectedSha256: null,
    createParents: true,
    mode: 0o600,
  });

  if (result.outcome !== "written") throw new Error("Couldn’t save the image.");

  return `![${name}](<${path.replaceAll("\\", "/")}>)`;
}
