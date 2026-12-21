import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";

import {
  delegatedExternalWriteOwner,
  summarizeAgentModels,
  summarizeConfigValues,
} from "../attention/plain-copy.js";
import { useDraft, useMachines } from "../data/hooks.js";
import { Button, Chip, ErrorAlert, Skeleton } from "../primitives.js";
import { MachineTabs, Page, PublishedChip, useGo, useMachineCrumbs } from "../shell.js";

export function MachineSettings({ machineId }: { machineId: string }) {
  const draft = useDraft(machineId);
  const machines = useMachines(null);
  const go = useGo();
  const machine = machines.data?.find((item) => item.machineId === machineId);
  const crumbs = useMachineCrumbs(machineId);
  const document = draft.data?.document;

  const configRows = document ? summarizeConfigValues(document) : [];
  const modelRows = document ? summarizeAgentModels(document.states) : [];

  const externalWrite = (document?.states ?? []).filter(
    (state) =>
      (state.kind === "agent" || state.kind === "command") && state.effect === "external-write",
  );

  return (
    <Page
      crumbs={crumbs}
      title={machine?.name ?? "Settings"}
      titleExtra={
        machine === undefined ? undefined : (
          <PublishedChip versionNumber={machine.latestVersionNumber} />
        )
      }
      tabs={<MachineTabs machineId={machineId} active="settings" />}
      width="narrow"
    >
      {draft.error === null ? null : (
        <ErrorAlert error={draft.error} onRetry={draft.refetch} subject="machine" />
      )}
      {document === undefined && draft.error === null ? <Skeleton rows={4} height={32} /> : null}
      {document === undefined ? null : (
        <>
          <section className="stm-card" aria-labelledby="stm-settings-config">
            <header className="stm-card-head stm-card-head--row">
              <div>
                <h2 id="stm-settings-config" className="stm-section-title">
                  Configuration
                </h2>
                <p className="stm-card-note">
                  Defaults used by new versions. Edit and publish to apply to running watchers.
                </p>
              </div>
              <Button
                variant="secondary"
                icon="Edit"
                onClick={() => go({ screen: "draft", machineId, selection: null })}
              >
                Edit settings
              </Button>
            </header>
            {configRows.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">No configurable settings.</p>
            ) : (
              <dl className="stm-kv-list">
                {configRows.map((row) => (
                  <div key={row.key} className="stm-kv-row">
                    <dt title={row.hint ?? undefined}>{row.label}</dt>
                    <dd>{row.valueText}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          <section className="stm-card" aria-labelledby="stm-settings-models">
            <header className="stm-card-head">
              <h2 id="stm-settings-models" className="stm-section-title">
                Models &amp; steps
              </h2>
              <p className="stm-card-note">
                Configured AI model and permission mode per agent step.
              </p>
            </header>
            {modelRows.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">No agent steps configured.</p>
            ) : (
              <ul className="stm-card-list">
                {modelRows.map((row) => (
                  <li key={row.stateId} className="stm-model-row">
                    <span className="font-medium">{row.stateTitle}</span>
                    <span className="stm-model-meta">
                      <Chip tone="muted">{row.providerId}</Chip>
                      <code className="font-mono text-xs">{row.model}</code>
                      <span className="text-muted-foreground">
                        {row.reasoningLevel} · {row.permissionMode}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="stm-card" aria-labelledby="stm-settings-authority">
            <header className="stm-card-head">
              <h2 id="stm-settings-authority" className="stm-section-title">
                External actions &amp; permissions
              </h2>
              <p className="stm-card-note">
                Steps that can create pull requests, merge, or update external services.
              </p>
            </header>
            {externalWrite.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">
                No step changes external services.
              </p>
            ) : (
              <ul className="stm-card-list">
                {externalWrite.map((state) => {
                  const owner = delegatedExternalWriteOwner(state);

                  return (
                    <li key={state.id}>
                      <span className="font-medium">{state.title}</span>
                      {state.kind === "agent" || state.kind === "command" ? (
                        <span className="text-muted-foreground"> · {state.effectTarget}</span>
                      ) : null}
                      <p className="m-0 text-xs text-muted-foreground">
                        {owner === "sentry"
                          ? "Authorized through your Sentry plugin route & repository config."
                          : owner === "github"
                            ? "Authorized through your GitHub plugin policy & repository config."
                            : "Needs verifiable approval (not available yet), unless an exact existing standing authority covers it."}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <details className="stm-card stm-disclosure-card">
            <summary className="stm-disclosure-summary">
              <Icon
                name="ChevronRight"
                fallback="Circle"
                aria-hidden
                className="stm-disclosure-icon"
              />
              <span className="stm-section-title">Advanced technical details</span>
            </summary>
            <div className="stm-disclosure-body">
              <div>
                <h3 className="stm-micro-label mb-2">Runtime limits</h3>
                <dl className="stm-kv-list">
                  <div className="stm-kv-row">
                    <dt>Instant steps per wake</dt>
                    <dd className="tabular-nums">{document.limits.microstepsPerWake}</dd>
                  </div>
                  <div className="stm-kv-row">
                    <dt>Step starts per 5 minutes</dt>
                    <dd className="tabular-nums">{document.limits.actionStartsPerFiveMinutes}</dd>
                  </div>
                  <div className="stm-kv-row">
                    <dt>Repair attempts per source</dt>
                    <dd className="tabular-nums">{document.limits.repairAttemptsPerSubject}</dd>
                  </div>
                </dl>
              </div>
              <div>
                <h3 className="stm-micro-label mb-2">Context schema</h3>
                {Object.keys(document.contextSchema.properties).length === 0 ? (
                  <p className="m-0 text-sm text-muted-foreground">No context values.</p>
                ) : (
                  <dl className="stm-kv-list">
                    {Object.entries(document.contextSchema.properties).map(([key, schema]) => (
                      <div key={key} className="stm-kv-row">
                        <dt>
                          <code className="font-mono text-foreground">{key}</code>
                        </dt>
                        <dd>
                          {schema.type}
                          <span className="text-muted-foreground">
                            {schema.readOnly === true ? " · read only" : " · writable"}
                          </span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </div>
          </details>
        </>
      )}
    </Page>
  );
}
