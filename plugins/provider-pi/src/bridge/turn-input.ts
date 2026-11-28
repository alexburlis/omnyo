import { readFileSync, statSync } from "node:fs";
import {
  mimeTypeFromExtension,
  type PromptInput,
} from "@omnyo/plugin-sdk/provider-bridge";
import type { ImageContent } from "@earendil-works/pi-ai";

const MAX_LOCAL_IMAGE_BYTES = 10 * 1024 * 1024;

interface ExtractedPiPromptInput {
  text: string;
  images: ImageContent[];
}

interface SelectedPiSkill {
  chunkIndex: number;
  end: number;
  name: string;
  start: number;
}

export function extractPiPromptInput(
  input: PromptInput[],
): ExtractedPiPromptInput | null {
  const chunks: string[] = [];
  const images: ImageContent[] = [];
  const skills: SelectedPiSkill[] = [];

  for (const item of input) {
    if (item.type === "text") {
      const chunkIndex = chunks.push(item.text) - 1;

      for (const mention of item.mentions) {
        const resource = mention.resource;

        if (
          resource.kind === "command" &&
          resource.source === "skill" &&
          (resource.trigger === "/" || resource.trigger === "$") &&
          mention.start < mention.end &&
          mention.end <= item.text.length &&
          item.text.slice(mention.start, mention.end) ===
            `${resource.trigger}${resource.name}`
        ) {
          skills.push({
            chunkIndex,
            end: mention.end,
            name: resource.name,
            start: mention.start,
          });
        }
      }
    } else if (item.type === "localImage") {
      try {
        const fileStat = statSync(item.path);

        if (!fileStat.isFile() || fileStat.size > MAX_LOCAL_IMAGE_BYTES) {
          throw new Error("Local image is unavailable or exceeds size limit");
        }

        const data = readFileSync(item.path).toString("base64");
        images.push({
          type: "image",
          data,
          mimeType: mimeTypeFromExtension(item.path),
        });
      } catch {
        chunks.push(`[Attached image: ${item.path}]`);
      }
    } else if (item.type === "image") {
      chunks.push(`[Attached image: ${item.url}]`);
    } else if (item.type === "localFile") {
      chunks.push(
        item.name
          ? `[Attached file "${item.name}": ${item.path}]`
          : `[Attached file: ${item.path}]`,
      );
    }
  }

  const [skill] = skills;

  if (skills.length === 1 && skill) {
    const chunk = chunks[skill.chunkIndex];

    if (chunk !== undefined) {
      chunks[skill.chunkIndex] =
        `${chunk.slice(0, skill.start)}${chunk.slice(skill.end)}`;
      const argumentsText = chunks.join("\n");
      const separator = argumentsText.startsWith(" ") ? "" : " ";

      return {
        text: `/skill:${skill.name}${argumentsText ? `${separator}${argumentsText}` : ""}`,
        images,
      };
    }
  }

  const text = chunks.length > 0 ? chunks.join("\n") : null;

  if (!text && images.length === 0) return null;

  return { text: text ?? "", images };
}
