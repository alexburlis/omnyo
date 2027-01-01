import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { Slider } from "@omnyo/shared-ui/slider";
import { Switch } from "@omnyo/shared-ui/switch";
import { iconForTone } from "@/components/ui/app-toast";
import type { NotificationDemo } from "./notifications";
import {
  BASIC_SAMPLES,
  STRESS_SAMPLES,
  workspaceExamples,
  SCENARIO_NOTES,
  COMPOSER_SAMPLES,
  type ComposerSample,
  DEFAULTS,
  GROUPS,
  TOAST_SAMPLES,
  changedKeys,
  handoff,
  type Settings,
  type Control,
} from "./settings";

type EditorProps = {
  settings: Settings;
  update: (next: Settings) => void;
};

function Field({
  control,
  settings,
  update,
}: EditorProps & { control: Control }) {
  const { key, label, source } = control;
  const id = "control-" + key;
  const value = settings[key];
  const changed = value !== DEFAULTS[key];
  const [draft, setDraft] = useState<string>();

  const composerControl =
    key === "reflection" || key === "composerBlur" || key === "composerOpacity";

  const change = (next: string | number) =>
    update({
      ...settings,
      [key]: next,
      ...(composerControl && next !== DEFAULTS[key] ? { glass: 1 } : {}),
    });

  if (key === "glass" || key === "refraction")
    return (
      <label className="lab-caption lab-finish">
        <span>{label}</span>
        <Switch
          id={id}
          aria-label={label}
          checked={Boolean(value)}
          onCheckedChange={(checked) => change(checked ? 1 : 0)}
        />
      </label>
    );

  const revert = () => {
    setDraft(undefined);
    change(DEFAULTS[key]);
  };

  return (
    <div className={"lab-field lab-" + control.kind}>
      <div className="lab-caption">
        <label htmlFor={id}>{label}</label>
        {changed && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={"Reset " + label}
            onClick={revert}
          >
            <Icon name="RotateCcw" aria-hidden />
          </Button>
        )}
      </div>
      {control.kind === "color" ? (
        <>
          <div
            className="lab-swatch"
            style={{ backgroundColor: settings[control.key] }}
          >
            <input
              type="color"
              aria-label={"Pick " + label}
              value={settings[control.key]}
              onChange={(event) => change(event.target.value)}
            />
          </div>
          <div className="lab-value">
            <input
              id={id}
              type="text"
              aria-label={label}
              spellCheck={false}
              autoComplete="off"
              maxLength={7}
              value={draft ?? value}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                const text = event.target.value;
                setDraft(text);

                if (/^#?[a-f0-9]{6}$/i.test(text))
                  change("#" + text.replace(/^#/, "").toLowerCase());
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              onBlur={() => setDraft(undefined)}
            />
          </div>
          <code>{source}</code>
        </>
      ) : (
        <>
          <div className="lab-value">
            <input
              id={id}
              type="number"
              aria-label={label}
              min={control.min}
              max={control.max}
              step={control.step}
              value={draft ?? value}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                const input = event.currentTarget;
                setDraft(input.value);

                if (
                  input.validity.valid &&
                  Number.isFinite(input.valueAsNumber)
                )
                  change(input.valueAsNumber);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              onBlur={() => setDraft(undefined)}
            />
            <span>{control.unit}</span>
          </div>
          <Slider
            aria-label={label + " slider"}
            aria-valuetext={value + " " + control.unit}
            min={control.min}
            max={control.max}
            step={control.step}
            value={[settings[control.key]]}
            onValueChange={([next]) => {
              if (next !== undefined) change(next);
            }}
          />
        </>
      )}
    </div>
  );
}

const notes: Record<string, string> = {
  Glass: "Scroll the map behind the glass to see the effect.",
  Colors: "Pick a swatch or type a hex value. Only the preview changes.",
  Layout:
    "Open All projects for menu spacing. Right-click a chat to check long labels.",
  Motion:
    "Toggle Glance in the composer to try panel timing. Replay the menu or use Phone to try sheets.",
};

function sampleIcon(key: Exclude<NotificationDemo, "clear">) {
  if (key === "needs") return "CircleQuestion";

  if (key === "stack" || key === "burst") return "Layers";

  if (key === "loading") return "Clock";

  return iconForTone(key);
}

function ToastExamples({
  onToast,
  sample,
}: {
  sample: NotificationDemo;
  onToast: (demo: NotificationDemo) => void;
}) {
  return (
    <section className="lab-toasts" aria-label="Notification examples">
      <div className="lab-heading">
        <h3>Notification toasts</h3>
        <Button variant="ghost" size="sm" onClick={() => onToast("clear")}>
          Clear
        </Button>
      </div>
      <div className="lab-samples">
        {(Object.keys(TOAST_SAMPLES) as NotificationDemo[])
          .filter((key) => key !== "clear")
          .map((key) => (
            <Button
              size="sm"
              variant="outline"
              key={key}
              className={
                key === "needs" || key === "burst" ? "lab-needs" : undefined
              }
              aria-pressed={sample === key}
              onClick={() => onToast(key)}
            >
              <Icon name={sampleIcon(key)} aria-hidden />
              {TOAST_SAMPLES[key]}
            </Button>
          ))}
      </div>
      <p className="lab-note">
        {sample === "needs"
          ? "The question stays until you answer. Replies only affect this preview."
          : "Set duration to 0 to keep a toast open."}
      </p>
    </section>
  );
}

function GlanceCompare({
  settings,
  update,
  onToggleGlance,
  disabled,
}: EditorProps & { onToggleGlance: () => void; disabled: boolean }) {
  const isNew =
    settings.expand === DEFAULTS.expand &&
    settings.collapse === DEFAULTS.collapse;

  const isPrevious = settings.expand === 250 && settings.collapse === 250;

  return (
    <section
      className="lab-glance-compare"
      aria-label="Glance motion comparison"
    >
      <div className="lab-heading">
        <h3>Glance speed</h3>
        <Button
          disabled={disabled}
          size="sm"
          variant="outline"
          onClick={onToggleGlance}
        >
          <Icon name="ListTodo" aria-hidden />
          Toggle Glance
        </Button>
      </div>
      <div className="lab-compare-presets">
        <Button
          size="sm"
          variant="outline"
          aria-pressed={isNew}
          onClick={() => {
            update({
              ...settings,
              expand: DEFAULTS.expand,
              collapse: DEFAULTS.collapse,
            });

            if (!disabled) onToggleGlance();
          }}
        >
          {`New (${DEFAULTS.expand} / ${DEFAULTS.collapse} ms)`}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={isPrevious}
          onClick={() => {
            update({ ...settings, expand: 250, collapse: 250 });

            if (!disabled) onToggleGlance();
          }}
        >
          Previous (250 / 250 ms)
        </Button>
      </div>
      <p className="lab-note">
        48% faster opening and 60% faster closing. Clicking either preset
        applies its timing and toggles Glance immediately.
      </p>
    </section>
  );
}

export function Inspector({
  example,
  onExample,
  settings,
  update,
  composer,
  onComposer,
  sample,
  onToast,
  onToggleGlance,
}: EditorProps & {
  composer: ComposerSample;
  onComposer: (sample: ComposerSample) => void;
  example: string;
  onExample: (value: string) => void;
  sample: NotificationDemo;
  onToast: (demo: NotificationDemo) => void;
  onToggleGlance: () => void;
}) {
  const [section, setSection] = useState("Glass");
  const count = changedKeys(settings).length;
  const group = GROUPS.find((item) => item.label === section);

  return (
    <aside aria-label="Design controls" className="lab-inspector">
      <div className="lab-heading">
        <h2>Controls</h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            update(DEFAULTS);

            if (composer !== "inbox") onComposer("chat");
            onToast("clear");
          }}
          disabled={
            !count &&
            sample === "clear" &&
            (composer === "chat" || composer === "inbox")
          }
        >
          <Icon name="RotateCcw" aria-hidden />
          Reset all
        </Button>
      </div>
      <SegmentedControl
        ariaLabel="Design controls"
        fullWidth
        value={section}
        onValueChange={setSection}
        options={[
          ...GROUPS.map(({ label }) => ({ value: label, label })),
          { value: "Changes", label: "Changes" },
        ]}
      />
      <div className="lab-fields" key={section}>
        {group ? (
          <>
            {section === "Glass" && (
              <section className="lab-toasts" aria-label="Composer preview">
                {composer !== "inbox" &&
                  [
                    { title: "Scenarios", samples: STRESS_SAMPLES },
                    { title: "Composer", samples: BASIC_SAMPLES },
                  ].map(({ title, samples }) => (
                    <div key={title}>
                      <h3>{title}</h3>
                      <div className="lab-samples">
                        {(Object.keys(samples) as ComposerSample[]).map(
                          (key) => (
                            <Button
                              key={key}
                              size="sm"
                              variant="outline"
                              className={
                                key === "review" ? "col-span-full" : undefined
                              }
                              aria-pressed={composer === key}
                              onClick={() => onComposer(key)}
                            >
                              {COMPOSER_SAMPLES[key]}
                            </Button>
                          ),
                        )}
                      </div>
                    </div>
                  ))}
                {composer === "inbox" && (
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    Workspace state
                    <select
                      value={example}
                      onChange={(event) => onExample(event.target.value)}
                      className="w-full rounded-md border border-border bg-background p-2 text-foreground"
                    >
                      {Object.entries(workspaceExamples).map(([key, title]) => (
                        <option key={key} value={key}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {Object.hasOwn(SCENARIO_NOTES, composer) ? (
                  <p className="lab-note">
                    {composer === "inbox" && example
                      ? "Use the Chats examples at the top of the list to open New chat, see the chatbox or try the narrow sidebar."
                      : SCENARIO_NOTES[composer as keyof typeof SCENARIO_NOTES]}
                  </p>
                ) : (
                  composer !== "chat" && (
                    <p className="lab-note">
                      Select Original to compare the same example.
                    </p>
                  )
                )}
              </section>
            )}
            <p className="lab-note">
              {composer === "inbox" && section === "Glass"
                ? "Press N in the preview to start a chat. Changing workspace state resets sample data."
                : notes[section]}
            </p>
            {section === "Motion" && (
              <GlanceCompare
                disabled={composer === "empty" || composer === "inbox"}
                settings={settings}
                update={update}
                onToggleGlance={onToggleGlance}
              />
            )}
            {group.controls.map((control) => (
              <div key={control.key}>
                {control.key === "toastDuration" && (
                  <ToastExamples onToast={onToast} sample={sample} />
                )}
                <Field control={control} settings={settings} update={update} />
              </div>
            ))}
          </>
        ) : (
          <>
            <p className="lab-note">
              {count
                ? "Copy these changes for an agent to apply in source."
                : "Adjust any setting to see the exact changes here."}
            </p>
            <pre className="lab-diff">{handoff(settings)}</pre>
          </>
        )}
      </div>
      <div className="lab-status">
        <span>
          {count
            ? count === 1
              ? "1 change"
              : count + " changes"
            : "Onyx defaults"}
        </span>
        <span>Preview only</span>
      </div>
    </aside>
  );
}
