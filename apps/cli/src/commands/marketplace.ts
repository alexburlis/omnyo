import { resolve } from "node:path";
import { Command } from "commander";
import type { PluginMarketplace } from "@omnyo/server-contract";
import { renderBorderlessTable } from "../table.js";
import { renderResult, sdkAction, type JsonOutputOptions } from "./helpers.js";

function normalizeSource(source: string): string {
  const trimmed = source.trim();

  return trimmed.startsWith("path:")
    ? `path:${resolve(trimmed.slice("path:".length))}`
    : trimmed;
}

function formatTimestamp(value: number | null): string {
  if (value === null) return "never";
  const date = new Date(value);

  return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
}

function printMarketplace(marketplace: PluginMarketplace): void {
  console.log(`${marketplace.name}  ${marketplace.displayName}`);
  console.log(`  source: ${marketplace.source}`);

  if (marketplace.subdirectory !== null) {
    console.log(`  subdirectory: ${marketplace.subdirectory}`);
  }

  if (marketplace.resolvedCommit !== null) {
    console.log(`  commit: ${marketplace.resolvedCommit}`);
  }

  console.log(`  entries: ${marketplace.entryCount}`);
  console.log(`  refreshed: ${formatTimestamp(marketplace.lastRefreshAt)}`);

  if (marketplace.lastError !== null) {
    console.log(`  last error: ${marketplace.lastError}`);
  }
}

export function registerMarketplaceCommands(
  program: Command,
  getUrl: () => string,
): void {
  const marketplace = program
    .command("marketplace")
    .description("Manage the plugin marketplaces Omnyo reads catalogs from");

  marketplace
    .command("add <source>")
    .description(
      "Add a marketplace from an https manifest URL, git:<url>[@<ref>], or path:<directory> (validates and caches the catalog; installs nothing)",
    )
    .option(
      "--subdirectory <path>",
      "Read marketplace.json from this directory of a git: repository instead of its root",
    )
    .option("--json", "Output JSON")
    .action(
      sdkAction(
        getUrl,
        async (
          sdk,
          source: string,
          opts: JsonOutputOptions & { subdirectory?: string },
        ) => {
          const added = await sdk.plugins.marketplaces.add({
            source: normalizeSource(source),
            ...(opts.subdirectory === undefined
              ? {}
              : { subdirectory: opts.subdirectory }),
          });

          renderResult(opts, added, (item) => {
            console.log(`Added marketplace ${item.name}:`);
            printMarketplace(item);
            console.log(
              `Adding a marketplace installs nothing. Install an entry with \`omnyo plugin install <id>@${item.name}\`.`,
            );
          });
        },
      ),
    );

  marketplace
    .command("list")
    .description("List the marketplaces Omnyo reads catalogs from")
    .option("--json", "Output JSON")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOutputOptions) => {
        const marketplaces = await sdk.plugins.marketplaces.list();

        renderResult(opts, marketplaces, (entries) => {
          const showSubdirectory = entries.some(
            (entry) => entry.subdirectory !== null,
          );

          console.log(
            renderBorderlessTable(
              {
                head: [
                  "Name",
                  "Source",
                  ...(showSubdirectory ? ["Subdirectory"] : []),
                  "Entries",
                  "Refreshed",
                ],
                colWidths: [
                  26,
                  showSubdirectory ? 42 : 58,
                  ...(showSubdirectory ? [16] : []),
                  9,
                  26,
                ],
                trimTrailingWhitespace: true,
              },
              entries.map((entry) => [
                entry.official ? `${entry.name} (official)` : entry.name,
                entry.source,
                ...(showSubdirectory ? [entry.subdirectory ?? ""] : []),
                String(entry.entryCount),
                entry.lastError === null
                  ? formatTimestamp(entry.lastRefreshAt)
                  : `failed: ${entry.lastError}`,
              ]),
            ),
          );
        });
      }),
    );

  marketplace
    .command("refresh [name]")
    .description(
      "Re-read one marketplace catalog, or every one of them. Discovery metadata and icons only: a refresh never installs, updates, or runs plugin code",
    )
    .option("--json", "Output JSON")
    .action(
      sdkAction(
        getUrl,
        async (sdk, name: string | undefined, opts: JsonOutputOptions) => {
          const results = await sdk.plugins.marketplaces.refresh(
            name === undefined ? {} : { name },
          );

          renderResult(opts, results, (items) => {
            for (const result of items) {
              console.log(
                result.ok
                  ? `${result.name}: ${result.marketplace.entryCount} entries`
                  : `${result.name}: refresh failed (${result.error ?? "unknown error"}); keeping the last catalog`,
              );
            }

            if (items.some((result) => !result.ok)) process.exit(1);
          });
        },
      ),
    );

  marketplace
    .command("remove <name>")
    .description(
      "Forget a marketplace. omnyo-official cannot be removed. Installed plugins keep their direct sources",
    )
    .option("--json", "Output JSON")
    .action(
      sdkAction(getUrl, async (sdk, name: string, opts: JsonOutputOptions) => {
        const removed = await sdk.plugins.marketplaces.remove({ name });

        renderResult(opts, removed, (item) => {
          console.log(`Removed marketplace ${name}.`);

          if (item.convertedPluginIds.length === 0) return;
          console.log(
            `Kept as direct installs: ${item.convertedPluginIds.join(", ")}`,
          );
        });
      }),
    );
}
