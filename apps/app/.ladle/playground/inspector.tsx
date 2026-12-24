import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { Slider } from "@omnyo/shared-ui/slider";
import {
  DEFAULTS,
  GROUPS,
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

  const change = (next: string | number) =>
    update({ ...settings, [key]: next });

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
  Colors: "Pick a swatch or type a hex value. Only the preview changes.",
  Layout:
    "Open All projects for menu spacing. Right-click a chat to check long labels.",
  Motion:
    "Replay the menu, hover the branch or toggle activity. Use Phone to try sheet motion.",
};

export function Inspector({ settings, update }: EditorProps) {
  const [section, setSection] = useState("Colors");
  const count = changedKeys(settings).length;
  const group = GROUPS.find((item) => item.label === section);

  return (
    <aside aria-label="Design controls" className="lab-inspector">
      <div className="lab-heading">
        <h2>Controls</h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => update(DEFAULTS)}
          disabled={!count}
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
            <p className="lab-note">{notes[section]}</p>
            {group.controls.map((control) => (
              <Field
                key={control.key}
                control={control}
                settings={settings}
                update={update}
              />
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
