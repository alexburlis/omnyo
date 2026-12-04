import { useEffect } from "react";

import { sendSiteUsage } from "../analytics/usage";
import { SiteFooter, SiteNav } from "../landing/site-chrome";
import {
  exploreSkillFilePath,
  exploreSkillItemFilePath,
  exploreSkillZipPath,
} from "./catalog";
import type { ExploreSkillDetail } from "./catalog.server";
import { marketplacePaths } from "./marketplace";
import { KindIcon, RelatedLinks, itemByline } from "./ExploreParts";

export function ExploreSkillPage({
  item,
  release,
  items,
  related,
}: ExploreSkillDetail) {
  const { slug } = item;
  const { sha256, upstream, groups } = release;
  const filePath = exploreSkillFilePath(slug, sha256);
  const zipPath = exploreSkillZipPath(slug, sha256);
  const openLink = `omnyo://skills/import/${slug}/${sha256}`;
  const itemsById = new Map(items.map((entry) => [entry.id, entry]));

  useEffect(() => {
    sendSiteUsage({ name: "listing_open", kind: "skill" });
  }, [slug]);

  return (
    <>
      <SiteNav current="skills" path={item.path} />
      <div className="wrap ex-page">
        <main id="main-content">
          <a className="ex-back" href={marketplacePaths.skill}>
            ← Skills
          </a>
          <header className="ex-detail-header">
            <span className="ex-plugin-mark" aria-hidden="true">
              <KindIcon kind="skill" />
            </span>
            <p className="ex-eyebrow">{itemByline(item)}</p>
            <h1>{item.title}</h1>
            <p className="ex-lead">{item.summary}</p>
            <div className="ex-actions">
              <a
                className="btn btn-primary"
                href={openLink}
                onClick={() =>
                  sendSiteUsage({ name: "install_intent", kind: "skill" })
                }
              >
                {upstream
                  ? `Install all ${release.skills.length} in Omnyo`
                  : "Install in Omnyo"}
              </a>
              <a className="btn btn-ghost" href={filePath} download>
                Download pack
              </a>
              <a className="btn btn-ghost" href={zipPath} download>
                Download ZIP
              </a>
              {upstream ? (
                <a
                  className="btn btn-ghost"
                  href={upstream.repoUrl}
                  rel="noreferrer"
                >
                  View on GitHub
                </a>
              ) : null}
            </div>
            {upstream ? (
              <p className="ex-small ex-skill-hint">
                By{" "}
                <a
                  href={upstream.websiteUrl ?? upstream.authorUrl}
                  rel="noreferrer"
                >
                  {upstream.author}
                </a>{" "}
                ·{" "}
                <a href={upstream.repoUrl} rel="noreferrer">
                  {upstream.repo}
                </a>{" "}
                (<code>@{upstream.revision.slice(0, 7)}</code>) ·{" "}
                <a href={upstream.licenseUrl} rel="noreferrer">
                  {release.license} license
                </a>
              </p>
            ) : (
              <p className="ex-small ex-skill-hint">
                Review the pack in the Omnyo desktop app before installing.
              </p>
            )}
          </header>
          <section className="ex-section" aria-labelledby="ex-included-heading">
            <h2 id="ex-included-heading">
              {upstream
                ? `All ${release.skills.length} skills included`
                : "What’s included"}
            </h2>
            {upstream && groups?.length ? (
              <div className="ex-skill-groups">
                {groups.map((group) => (
                  <div className="ex-skill-group" key={group.id}>
                    <h3>
                      {group.title}{" "}
                      <span className="ex-small">
                        ({group.skillIds.length})
                      </span>
                    </h3>
                    <p className="ex-small">{group.description}</p>
                    <ul className="ex-skill-rows">
                      {group.skillIds.map((skillId) => {
                        const entry = itemsById.get(skillId);
                        const skillSha = entry?.sha256 ?? sha256;

                        const hasSupport =
                          (entry?.supportingFiles.length ?? 0) > 0;

                        const mdHref = exploreSkillItemFilePath(
                          slug,
                          skillId,
                          skillSha,
                          "md",
                        );

                        const packHref = exploreSkillItemFilePath(
                          slug,
                          skillId,
                          skillSha,
                          "pack",
                        );

                        const itemZipHref = exploreSkillItemFilePath(
                          slug,
                          skillId,
                          skillSha,
                          "zip",
                        );

                        return (
                          <li className="ex-skill-row" key={skillId}>
                            <div className="ex-skill-row-main">
                              <div className="ex-skill-row-title">
                                {entry?.detailPath ? (
                                  <a href={entry.detailPath}>{entry.title}</a>
                                ) : (
                                  <span>{skillId}</span>
                                )}
                                <code>{skillId}</code>
                                {hasSupport ? (
                                  <span className="ex-small ex-skill-files">
                                    Includes {entry?.supportingFiles.join(", ")}
                                  </span>
                                ) : null}
                              </div>
                              {entry?.summary ? (
                                <p className="ex-small">{entry.summary}</p>
                              ) : null}
                            </div>
                            <div className="ex-skill-row-actions">
                              <a
                                className="btn btn-ghost ex-btn-compact"
                                href={`omnyo://skills/source/${skillId}/${skillSha}`}
                                onClick={() =>
                                  sendSiteUsage({
                                    name: "install_intent",
                                    kind: "skill",
                                  })
                                }
                              >
                                Install
                              </a>
                              {hasSupport ? (
                                <>
                                  <a
                                    className="btn btn-ghost ex-btn-compact"
                                    href={packHref}
                                    download
                                  >
                                    Download pack
                                  </a>
                                  <a
                                    className="btn btn-ghost ex-btn-compact"
                                    href={itemZipHref}
                                    download
                                  >
                                    ZIP
                                  </a>
                                  <a
                                    className="btn btn-ghost ex-btn-compact"
                                    href={mdHref}
                                    download
                                  >
                                    SKILL.md
                                  </a>
                                </>
                              ) : (
                                <>
                                  <a
                                    className="btn btn-ghost ex-btn-compact"
                                    href={mdHref}
                                    download
                                  >
                                    Download SKILL.md
                                  </a>
                                  <a
                                    className="btn btn-ghost ex-btn-compact"
                                    href={itemZipHref}
                                    download
                                  >
                                    ZIP
                                  </a>
                                </>
                              )}
                              {entry?.sourceUrl ? (
                                <a
                                  className="btn btn-ghost ex-btn-compact"
                                  href={entry.sourceUrl}
                                  rel="noreferrer"
                                >
                                  GitHub
                                </a>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ex-skill-included">
                <div>
                  <h3>Skills</h3>
                  <ul className="ex-list">
                    {release.skills.map((skill) => (
                      <li key={skill}>
                        <code>{skill}</code>
                      </li>
                    ))}
                  </ul>
                </div>
                {release.prompts.length > 0 ? (
                  <div>
                    <h3>Saved prompts</h3>
                    <ul className="ex-list">
                      {release.prompts.map((prompt) => (
                        <li key={prompt}>{prompt}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            )}
            <p className="ex-small ex-skill-hint">
              Version {release.version} · {release.license} license
            </p>
          </section>
          {release.research ? (
            <section
              className="ex-section"
              aria-labelledby="ex-research-heading"
            >
              <h2 id="ex-research-heading">
                Research behind the Buyer Offer Panel
              </h2>
              <p>{release.research.description}</p>
              <p>
                <a href={release.research.url}>{release.research.title}</a>
              </p>
            </section>
          ) : null}
          {upstream ? (
            <section
              className="ex-section ex-credit"
              aria-labelledby="ex-credit-heading"
            >
              <h2 id="ex-credit-heading">Credit &amp; upstream source</h2>
              <p>
                Created and maintained by{" "}
                <a
                  href={upstream.websiteUrl ?? upstream.authorUrl}
                  rel="noreferrer"
                >
                  {upstream.author}
                </a>{" "}
                (
                <a href={upstream.authorUrl} rel="noreferrer">
                  GitHub
                </a>
                ) in{" "}
                <a href={upstream.repoUrl} rel="noreferrer">
                  {upstream.repo}
                </a>{" "}
                under the{" "}
                <a href={upstream.licenseUrl} rel="noreferrer">
                  {release.license} license
                </a>
                . Pinned at commit <code>{upstream.revision}</code>; every pack,
                ZIP, and individual skill download preserves the original
                license notice.
              </p>
            </section>
          ) : null}
          <section
            className="ex-section ex-handoff"
            aria-labelledby="ex-skill-install-heading"
          >
            <h2 id="ex-skill-install-heading">Install from a file</h2>
            <p>
              If the desktop link is unavailable, download the{" "}
              <code>.omnyoskillpack</code> or ZIP file. In Omnyo’s Skills,
              choose Import and select the downloaded pack or{" "}
              <code>SKILL.md</code> file to review it.
            </p>
          </section>
          <RelatedLinks links={related} />
        </main>
      </div>
      <SiteFooter current={item.path} />
    </>
  );
}
