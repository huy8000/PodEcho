import { useId, useState, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSettingsStore } from "../../stores/settingsStore";
import {
  LOG_THEME_OPTIONS,
  LOG_THEME_SWATCHES,
  hexToHsl,
  hslToHex,
  normalizeLogBackground,
  type Hsl,
} from "../../utils/logCanvasTheme";

export function LogCanvasColorSetting() {
  const { t } = useI18n();
  const name = useId();
  const theme = useSettingsStore((s) => s.logTheme);
  const color = useSettingsStore((s) => s.logBackground);
  const setTheme = useSettingsStore((s) => s.setLogTheme);
  const setColor = useSettingsStore((s) => s.setLogBackground);

  return (
    <fieldset className="min-w-0 space-y-2.5">
      <legend className="p-0 font-medium text-[var(--text-primary)]">
        {t("settings.logTheme")}
      </legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
        {LOG_THEME_OPTIONS.map((option) => {
          const selected = theme === option;
          const swatch = option === "follow"
            ? `linear-gradient(135deg, ${LOG_THEME_SWATCHES.light} 50%, ${LOG_THEME_SWATCHES.dark} 50%)`
            : option === "custom"
              ? color
              : LOG_THEME_SWATCHES[option];
          return (
            <label key={option} className="relative min-w-0 cursor-pointer">
              <input
                className="peer sr-only"
                type="radio"
                name={name}
                value={option}
                checked={selected}
                onChange={() => setTheme(option)}
              />
              <span className={`flex h-full min-h-8 items-center gap-2 rounded-lg border px-2.5 py-1.5 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--text-accent)] ${
                selected
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                  : "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}>
                <span
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 rounded border border-[var(--border-strong)] [forced-color-adjust:none]"
                  style={{ background: swatch }}
                />
                <span className="min-w-0 flex-1 break-words">
                  {t(`settings.logTheme.${option}`)}
                </span>
                {selected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
              </span>
            </label>
          );
        })}
      </div>
      {theme === "custom" && <CustomBackground color={color} onChange={setColor} />}
    </fieldset>
  );
}

function CustomBackground({ color, onChange }: { color: string; onChange: (color: string) => void }) {
  const { t } = useI18n();
  const errorId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [sliderEdit, setSliderEdit] = useState<{ color: string; hsl: Hsl } | null>(null);
  const hsl = sliderEdit?.color === color ? sliderEdit.hsl : hexToHsl(color);
  const { hue, saturation, lightness } = hsl;
  const tracks = {
    hue: "linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
    saturation: `linear-gradient(90deg, hsl(${hue}, 0%, ${lightness}%), hsl(${hue}, 100%, ${lightness}%))`,
    lightness: `linear-gradient(90deg, #000, hsl(${hue}, ${saturation}%, 50%), #fff)`,
  };

  function commitHex() {
    if (draft === null) return;
    const next = normalizeLogBackground(draft);
    setInvalid(next === null);
    if (next === null) return;
    onChange(next);
    setDraft(null);
    setSliderEdit(null);
  }

  function adjustColor(channel: keyof Hsl, value: number) {
    const nextHsl = { ...hsl, [channel]: value };
    const nextColor = hslToHex(nextHsl);
    // Keep hue and saturation while the color passes through black, white or gray.
    setSliderEdit({ color: nextColor, hsl: nextHsl });
    setDraft(null);
    setInvalid(false);
    onChange(nextColor);
  }

  return (
    <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex items-center gap-2 text-[var(--text-primary)]">
          <span
            aria-hidden="true"
            className="h-5 w-5 shrink-0 rounded border border-[var(--border-strong)] [forced-color-adjust:none]"
            style={{ backgroundColor: color }}
          />
          {t("settings.logTheme.background")}
        </div>
        <label className="flex items-center gap-2 text-[var(--text-secondary)]">
          {t("settings.logTheme.hex")}
          <input
            type="text"
            value={draft ?? color}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
            onBlur={commitHex}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              commitHex();
            }}
            className="font-mono-log h-7 w-24 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-accent)] aria-invalid:border-[var(--status-danger)]"
          />
        </label>
      </div>
      {invalid && (
        <p id={errorId} role="alert" className="text-[11px] text-[var(--status-danger)]">
          {t("settings.logTheme.invalidHex")}
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-x-3">
        {(["hue", "saturation", "lightness"] as const).map((channel) => {
          const value = Math.round(hsl[channel]);
          return (
            <label key={channel} className="flex min-w-0 flex-col text-[11px] text-[var(--text-secondary)]">
              {t(`settings.logTheme.${channel}`)}
              <input
                type="range"
                min={0}
                max={channel === "hue" ? 360 : 100}
                value={value}
                aria-valuetext={`${value}${channel === "hue" ? "°" : "%"}`}
                onChange={(event) => adjustColor(channel, event.currentTarget.valueAsNumber)}
                className="log-color-range focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-accent)]"
                style={{ "--color-track": tracks[channel] } as CSSProperties}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
