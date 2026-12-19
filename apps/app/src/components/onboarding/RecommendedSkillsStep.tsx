import { useMemo, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { sdk } from "@/lib/sdk";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { captureOnboardingError } from "@/lib/web-error-reporting";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";
import { SuccessCheck } from "./SuccessCheck";

const SKILL_DISCOVERY_PLUGIN_ID = "skill-discovery";

const SKILL_MARKETPLACE_URL = "https://omnyohq.com/explore/skills";

const POTETO_MODE_DOCS_URL =
  "https://github.com/cursor/plugins/blob/main/pstack/README.md#install";

const marketplaceItemSchema = z.object({
  kind: z.enum(["skill", "workflow", "connector"]),
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().optional(),
  publisher: z.string().min(1),
  category: z.string().min(1),
  sha256: z.string().optional(),
  setupUrl: z.string().optional(),
  detailPath: z.string().optional(),
});

const marketplaceGetOutputSchema = z.object({
  catalog: z.object({
    items: z.array(marketplaceItemSchema),
  }),
  reviewedSkills: z.record(z.string(), z.string()),
});

const packReviewOutputSchema = z.object({
  reviewId: z.string().min(1),
  digest: z.string().min(1),
});

const packConfirmOutputSchema = z.object({
  digest: z.string().min(1),
});

type MarketplaceSkill = z.infer<typeof marketplaceItemSchema> & {
  kind: "skill";
  sha256: string;
};

export function RecommendedSkillsStep({
  chrome,
  hostId,
  onBack,
  onContinue,
  onSkip,
}: {
  chrome: OnboardingStepChrome;
  hostId: string | null;
  onBack: () => void;
  onContinue: () => void;
  onSkip?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);

  const [installedSlugs, setInstalledSlugs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [rtkInstalling, setRtkInstalling] = useState(false);

  const [rtkInstalledVersion, setRtkInstalledVersion] = useState<string | null>(
    null,
  );

  const [error, setError] = useState<string | null>(null);

  const installedSkillsQuery = useQuery({
    queryKey: ["onboarding", "skills-installed", hostId],
    queryFn:
      hostId === null
        ? skipToken
        : ({ signal }) =>
            sdk.skills.list({
              projectId: PERSONAL_PROJECT_ID,
              environmentId: null,
              hostId,
              signal,
            }),
    select: ({ skills }) =>
      new Set(skills.map(({ name }) => name.toLowerCase())),
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    retry: false,
  });

  const rtkQuery = useQuery({
    queryKey: ["onboarding", "rtk", hostId],
    queryFn:
      hostId === null
        ? skipToken
        : ({ signal }) => sdk.hosts.rtkStatus({ hostId, signal }),
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    retry: false,
  });

  const marketplaceQuery = useQuery({
    queryKey: ["onboarding", "skills-marketplace"],
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: SKILL_DISCOVERY_PLUGIN_ID,
        method: "marketplaceGet",
        input: {},
        outputSchema: marketplaceGetOutputSchema,
        signal,
      }),
    refetchOnWindowFocus: false,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const marketplaceSkills = useMemo<MarketplaceSkill[]>(
    () =>
      (marketplaceQuery.data?.catalog.items ?? []).filter(
        (item): item is MarketplaceSkill =>
          item.kind === "skill" && typeof item.sha256 === "string",
      ),
    [marketplaceQuery.data],
  );

  const potetoItem = marketplaceSkills.find(
    (item) => item.slug === "poteto-mode",
  );

  const isPotetoInstalled =
    installedSlugs.has("poteto-mode") ||
    installedSkillsQuery.data?.has("poteto-mode") === true ||
    installedSkillsQuery.data?.has("pstack:poteto-mode") === true;

  const isRtkInstalled =
    rtkInstalledVersion !== null || rtkQuery.data?.installed === true;

  const rtkVersion = rtkInstalledVersion ?? rtkQuery.data?.version ?? null;

  const filteredSkills = useMemo(() => {
    const query = search.trim().toLowerCase();

    return marketplaceSkills
      .filter((item) => item.slug !== "poteto-mode")
      .filter((item) =>
        query.length === 0
          ? true
          : item.title.toLowerCase().includes(query) ||
            (item.summary?.toLowerCase().includes(query) ?? false) ||
            item.category.toLowerCase().includes(query) ||
            item.publisher.toLowerCase().includes(query),
      )
      .slice(0, 40);
  }, [marketplaceSkills, search]);

  const installMarketplaceSkill = async (item: MarketplaceSkill) => {
    if (installingSlug !== null) return;
    setError(null);
    setInstallingSlug(item.slug);

    try {
      const review = await sdk.plugins.callRpc({
        pluginId: SKILL_DISCOVERY_PLUGIN_ID,
        method: "packReview",
        input: {
          projectId: PERSONAL_PROJECT_ID,
          environmentId: null,
          scope: "global",
          source: {
            kind: "marketplace",
            slug: item.slug,
            digest: item.sha256,
          },
        },
        outputSchema: packReviewOutputSchema,
      });

      await sdk.plugins.callRpc({
        pluginId: SKILL_DISCOVERY_PLUGIN_ID,
        method: "packConfirm",
        input: {
          reviewId: review.reviewId,
          digest: review.digest,
        },
        outputSchema: packConfirmOutputSchema,
      });

      setInstalledSlugs((prev) => new Set(prev).add(item.slug));
      void installedSkillsQuery.refetch();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : `Could not install ${item.title}.`;

      setError(message);
      captureOnboardingError(err, {
        step: "skills",
        action: "install_skill",
        provider: item.slug,
        failureCode: "skill_install_failed",
      });
    } finally {
      setInstallingSlug(null);
    }
  };

  const installRtk = async () => {
    if (hostId === null || rtkInstalling) return;
    setError(null);
    setRtkInstalling(true);

    try {
      const result = await sdk.hosts.installRtk({
        hostId,
        configureHooks: true,
      });

      if (!result.installed) {
        throw new Error(result.error ?? "RTK could not be installed.");
      }

      setRtkInstalledVersion(result.version ?? "installed");
      void rtkQuery.refetch();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not install RTK.";

      setError(message);
      captureOnboardingError(err, {
        step: "skills",
        action: "install_rtk",
        failureCode: "rtk_install_failed",
      });
    } finally {
      setRtkInstalling(false);
    }
  };

  const anyActionCompleted =
    installedSlugs.size > 0 || rtkInstalledVersion !== null;

  return (
    <OnboardingLayout
      {...chrome}
      step="skills"
      title="Recommended skills & tools"
      description="Install verified workflows and CLI helpers in one click."
      primaryLabel={anyActionCompleted ? "Continue" : "Skip"}
      primaryVariant={anyActionCompleted ? "default" : "outline"}
      onPrimary={anyActionCompleted ? onContinue : (onSkip ?? onContinue)}
      onBack={onBack}
    >
      <div className="flex min-h-0 flex-col gap-3">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">
                  Poteto Mode
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Playbooks for planning, reviewing, and verifying code changes.
                </p>
              </div>
            </div>
            <div className="mt-auto flex items-center justify-between gap-2 pt-1">
              {isPotetoInstalled ? (
                <SuccessCheck label="Installed" />
              ) : (
                <Button
                  type="button"
                  size="xs"
                  disabled={potetoItem === undefined || installingSlug !== null}
                  onClick={() => {
                    if (potetoItem) void installMarketplaceSkill(potetoItem);
                  }}
                >
                  {installingSlug === "poteto-mode" ? (
                    <Icon name="Spinner" aria-hidden className="animate-spin" />
                  ) : null}
                  Install
                </Button>
              )}
              <button
                type="button"
                onClick={() =>
                  openUrlInExternalBrowser(
                    potetoItem?.setupUrl ?? POTETO_MODE_DOCS_URL,
                  )
                }
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Docs
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-foreground">RTK</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Cuts verbose terminal output so coding agents use fewer tokens.
              </p>
            </div>
            <div className="mt-auto flex items-center justify-between gap-2 pt-1">
              {isRtkInstalled ? (
                <SuccessCheck
                  label={rtkVersion ? `Ready · ${rtkVersion}` : "Installed"}
                />
              ) : (
                <Button
                  type="button"
                  size="xs"
                  disabled={hostId === null || rtkInstalling}
                  onClick={() => void installRtk()}
                >
                  {rtkInstalling ? (
                    <Icon name="Spinner" aria-hidden className="animate-spin" />
                  ) : null}
                  {rtkInstalling ? "Installing…" : "Install"}
                </Button>
              )}
            </div>
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-2 rounded-xl border border-border bg-card p-3">
          <div className="flex items-center gap-2">
            <Input
              type="search"
              aria-label="Search Skills Marketplace"
              placeholder="Search skills marketplace…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8 flex-1 text-xs"
            />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => openUrlInExternalBrowser(SKILL_MARKETPLACE_URL)}
            >
              Web
              <Icon name="ArrowUpRight" aria-hidden />
            </Button>
          </div>

          {marketplaceQuery.isPending ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Loading marketplace…
            </p>
          ) : marketplaceQuery.isError ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Could not load the marketplace right now.
            </p>
          ) : filteredSkills.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              No matching skills found.
            </p>
          ) : (
            <ul
              aria-label="Marketplace skills"
              className="max-h-[190px] divide-y divide-border-hairline overflow-y-auto pr-1"
            >
              {filteredSkills.map((item) => {
                const installed =
                  installedSlugs.has(item.slug) ||
                  installedSkillsQuery.data?.has(item.slug.toLowerCase()) ===
                    true;

                const busy = installingSlug === item.slug;

                return (
                  <li
                    key={item.slug}
                    className="flex items-center gap-3 py-2 text-left"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">
                        {item.title}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {item.category} · {item.publisher}
                      </p>
                    </div>
                    {installed ? (
                      <SuccessCheck label="Installed" />
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={installingSlug !== null}
                        onClick={() => void installMarketplaceSkill(item)}
                      >
                        {busy ? (
                          <Icon
                            name="Spinner"
                            aria-hidden
                            className="animate-spin"
                          />
                        ) : null}
                        Install
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive-text">
            {error}
          </p>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}
