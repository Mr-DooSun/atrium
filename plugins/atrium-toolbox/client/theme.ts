// Common file (scripts/plugins.ts). The original is client/theme.ts at the repository root, and every
// plugin under plugins/ keeps a byte-for-byte copy at the same path. Edit the original there, then
// run `npm run sync:common`. Import only host modules, Node built-ins and other common files here.
import type { PluginSidebarViewProps } from "@getpaseo/plugin/client";

// Colors and row rhythm taken from Paseo's own sidebar (packages/app, sidebar-workspace-list,
// sidebar-workspace-row-content, status-ring, identity-colors). The plugin theme exposes fewer
// tokens than the app, so the status dot band is chosen here by the theme's brightness.

/** Paseo's own row rhythm. gap: between rows; lineGap: between a row's title and meta lines. */
export const ROW = { minHeight: 36, paddingVertical: 8, gap: 2, lineGap: 4 } as const;

type Colors = PluginSidebarViewProps["theme"]["colors"];

export interface Palette {
  background: string;
  foreground: string;
  muted: string;
  idle: string;
  guide: string;
  hover: string;
  /** A docked panel's surface, halfway between the base and hover, so hover still shows on it. */
  panel: string;
  pressed: string;
  selected: string;
  running: string;
  warning: string;
  danger: string;
  success: string;
  /** Colors a git worktree is told apart by; see `worktreeColor`. */
  worktrees: readonly string[];
  /** Project colors keep the same hue at each slot in both themes; see projectColor. */
  projects: readonly string[];
}

const DOT = {
  dark: { success: "#35c264", danger: "#f7796d", warning: "#db932e", running: "#5caaf6" },
  light: { success: "#299f51", danger: "#f12e2f", warning: "#b37824", running: "#268ae0" },
} as const;

/** Eight hues, spaced apart, none of them the status colors' exact green/red/amber. */
const WORKTREE = {
  dark: ["#7aa2f7", "#bb9af7", "#e0af68", "#73daca", "#f7768e", "#9ece6a", "#ff9e64", "#7dcfff"],
  light: ["#3b6fd4", "#8c4fd0", "#a8741a", "#1b8f7e", "#d03a5b", "#4f8a1c", "#cc5a14", "#1c82b0"],
} as const;

/** Dusty, low-chroma hues keep projects distinct from family, worktree and status colors. */
const PROJECT_COLORS = {
  dark: ["#ecb2be", "#c9987d", "#d6c390", "#96ae7f", "#9accaa", "#71afc3", "#aec4f3", "#b997c0"],
  light: ["#764450", "#8d6046", "#645323", "#5e7448", "#336144", "#377588", "#42547c", "#7e5f85"],
} as const;

/** Team role colors: six dusty hues outside the status hues (blue, red, amber, green) and away from
 * grey. Hues alone sit close in the gaps the status colors leave, so neighbouring hues also differ
 * in lightness: every pair is at least 0.10 apart in OKLab, every color at least 0.11 from a status
 * color, and at least 5.5:1 against white and near-black. Used only for role edges and bars on the
 * team map; the lead is drawn neutral. Slot `i` keeps its hue in both themes. */
const ROLE_COLORS = {
  dark: ["#83b8a9", "#bf92c6", "#c9c98c", "#bfbcfc", "#76dbf3", "#faa9c4"],
  light: ["#026e5b", "#5a2d61", "#525001", "#595493", "#114a56", "#89435d"],
} as const;

/** The team map's role colors for this palette's theme; slot `i` keeps its hue in both themes. */
export function roleColors(p: Pick<Palette, "background">): readonly string[] {
  return isDark(p.background) ? ROLE_COLORS.dark : ROLE_COLORS.light;
}

export function palette(c: Colors): Palette {
  const dark = isDark(c.surface0);
  const dot = dark ? DOT.dark : DOT.light;
  return {
    background: c.surface0,
    foreground: c.foreground,
    muted: c.foregroundMuted,
    idle: c.foregroundMuted,
    guide: c.border,
    hover: c.surface1,
    panel: mix(c.surface0, c.surface1, 0.5),
    pressed: c.surface2,
    selected: c.surface2,
    running: dot.running,
    warning: dot.warning,
    danger: dot.danger,
    success: dot.success,
    worktrees: dark ? WORKTREE.dark : WORKTREE.light,
    projects: dark ? PROJECT_COLORS.dark : PROJECT_COLORS.light,
  };
}

/** `a` moved `t` of the way to `b`, as #rrggbb; `a` unchanged when either color is unreadable. */
function mix(a: string, b: string, t: number): string {
  const from = parseRgb(a);
  const to = parseRgb(b);
  if (!from || !to) return a;
  return "#" + from.map((v, i) => Math.round(v + (to[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/** Reads rgb, rgba, rrggbb or rrggbbaa hex (the # is optional) and rgb()/rgba() (comma, space or slash separated); alpha is ignored. */
function parseRgb(color: string): [number, number, number] | null {
  const text = color.trim();
  const hex = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (hex) {
    const h = hex[1];
    const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
  }
  const fn = /^rgba?\(([^)]*)\)$/i.exec(text);
  if (!fn) return null;
  const parts = fn[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
  if (parts.length < 3) return null;
  const channels = parts.map((part) => {
    const n = parseFloat(part);
    if (!Number.isFinite(n)) return NaN;
    return Math.max(0, Math.min(255, part.endsWith("%") ? (n / 100) * 255 : n));
  });
  return channels.some(Number.isNaN) ? null : (channels as [number, number, number]);
}

/** Dark unless the color is readable and bright; a value this cannot read counts as dark. */
export function isDark(color: string): boolean {
  const rgb = parseRgb(color);
  if (!rgb) return true;
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 128;
}
