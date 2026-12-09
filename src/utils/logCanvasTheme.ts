import type { CSSProperties } from "react";

export const LOG_THEME_OPTIONS = ["follow", "dark", "light", "midnight", "warm", "custom"] as const;
export type LogThemeMode = (typeof LOG_THEME_OPTIONS)[number];

export const DEFAULT_LOG_BACKGROUND = "#24354A";
export const LOG_THEME_SWATCHES = {
  dark: "#090A0D",
  light: "#FCFCFE",
  midnight: "#17263C",
  warm: "#F5ECD9",
};

export function normalizeLogBackground(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^#/, "");
  return /^[\da-f]{6}$/i.test(hex) ? `#${hex.toUpperCase()}` : null;
}

type Rgb = [number, number, number];
export type Hsl = { hue: number; saturation: number; lightness: number };
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

function hexToRgb(hex: string): Rgb {
  const rgb = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16);
  return [rgb(1), rgb(3), rgb(5)];
}

export function hexToHsl(hex: string): Hsl {
  const [red, green, blue] = hexToRgb(hex).map((channel) => channel / 255);
  const high = Math.max(red, green, blue);
  const low = Math.min(red, green, blue);
  const chroma = high - low;
  const lightness = (high + low) / 2;
  if (chroma === 0) return { hue: 0, saturation: 0, lightness: lightness * 100 };

  let sector = (red - green) / chroma + 4;
  if (high === red) sector = (green - blue) / chroma;
  else if (high === green) sector = (blue - red) / chroma + 2;

  return {
    hue: (sector * 60 + 360) % 360,
    saturation: (chroma / (1 - Math.abs(2 * lightness - 1))) * 100,
    lightness: lightness * 100,
  };
}

export function hslToHex({ hue, saturation, lightness }: Hsl): string {
  const light = lightness / 100;
  const amplitude = (saturation / 100) * Math.min(light, 1 - light);
  const channel = (offset: number) => {
    const sector = (offset + hue / 30) % 12;
    const rgb = light - amplitude * Math.max(-1, Math.min(sector - 3, 9 - sector, 1));
    return Math.round(rgb * 255).toString(16).padStart(2, "0").toUpperCase();
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function luminance(color: Rgb): number {
  const [red, green, blue] = color.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function contrast(a: Rgb, b: Rgb): number {
  const left = luminance(a) + 0.05;
  const right = luminance(b) + 0.05;
  return Math.max(left, right) / Math.min(left, right);
}

function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  const mixChannel = (index: 0 | 1 | 2) => Math.round(a[index] + (b[index] - a[index]) * amount);
  return [mixChannel(0), mixChannel(1), mixChannel(2)];
}

function cssColor(color: Rgb): string {
  return `rgb(${color.join(" ")})`;
}

export function resolveLogCanvasTheme(mode: LogThemeMode, customBackground: string): {
  className: string;
  style?: CSSProperties;
} {
  if (mode === "follow") return { className: "" };
  if (mode === "dark") return { className: "log-theme-dark dark" };
  if (mode === "light") return { className: "log-theme-light" };

  const hex = mode === "custom" ? customBackground : LOG_THEME_SWATCHES[mode];
  const background = hexToRgb(hex);
  const isDark = contrast(WHITE, background) > contrast(BLACK, background);
  const ink = isDark ? WHITE : BLACK;

  // Keep changes to the selected background small, including for mid-tone colors.
  const surface = (tint: Rgb, amount: number) => {
    const candidate = mix(background, tint, amount);
    return contrast(ink, candidate) >= 4.5
      ? candidate
      : mix(background, isDark ? BLACK : WHITE, amount);
  };
  const hover = surface(ink, 0.06);
  const raised = surface(ink, 0.09);
  const selected = surface(isDark ? [120, 170, 255] : [40, 90, 220], 0.15);
  const warning = surface([235, 158, 32], 0.09);
  const error = surface([232, 86, 96], 0.09);
  const surfaces = [background, hover, raised, selected, warning, error];
  const readable = (preferred: Rgb) => {
    let color = preferred;
    for (let step = 1; step <= 10 && !surfaces.every((base) => contrast(color, base) >= 4.5); step++) {
      color = mix(preferred, ink, step / 10);
    }
    return cssColor(color);
  };
  const tone = (light: Rgb, dark: Rgb) => readable(isDark ? dark : light);
  const text = tone([30, 34, 42], [236, 239, 244]);

  return {
    className: `log-theme-colored ${isDark ? "log-theme-dark dark" : "log-theme-light"}`,
    style: {
      "--bg-window": hex,
      "--bg-sidebar": cssColor(hover),
      "--bg-surface": cssColor(raised),
      "--bg-elevated": cssColor(raised),
      "--bg-hover": cssColor(hover),
      "--bg-selected": cssColor(selected),
      "--bg-log-warn": cssColor(warning),
      "--bg-log-error": cssColor(error),
      "--text-primary": text,
      "--text-secondary": tone([67, 73, 85], [195, 202, 214]),
      "--text-muted": tone([89, 96, 109], [169, 181, 196]),
      "--text-accent": tone([24, 76, 174], [150, 198, 255]),
      "--status-ok": tone([28, 105, 65], [139, 222, 169]),
      "--status-warn": tone([130, 79, 10], [255, 210, 126]),
      "--status-danger": tone([164, 33, 49], [255, 167, 173]),
    } as CSSProperties,
  };
}
