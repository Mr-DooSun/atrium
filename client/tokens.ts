// Atrium's type, spacing and radius scale (docs/design/ui-ux-standards.md §4). Colors stay in
// theme.ts (shared with Atrium Toolbox); these sizes are Atrium's own, so Toolbox is untouched.
// Screens use these instead of literal numbers.

/** Seven text styles. Weights are 400, 600 and, for page titles only, 700. */
export const TYPE = {
  /** Badge counts and key hints, never sentences. */
  caption: { fontSize: 11, lineHeight: 14 },
  /** Meta lines, status words, a row's second line. */
  meta: { fontSize: 12, lineHeight: 16 },
  /** Buttons, tabs, field labels. */
  control: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  /** Body text, sidebar titles, inputs. */
  body: { fontSize: 14, lineHeight: 20 },
  /** Card, section and modal titles. */
  heading: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  /** Page title at compact widths. */
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  /** Page title at wide widths. */
  display: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.5 },
} as const;

/** The 4px grid. */
export const SPACE = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

/** sm: badges, small icon buttons. md: buttons, inputs, rows. lg: cards, modals. */
export const RADIUS = { sm: 6, md: 8, lg: 12 } as const;

/** One opacity for anything disabled. */
export const DISABLED_OPACITY = 0.5;

/** Touch and compact targets are at least this tall and wide. */
export const TOUCH_TARGET = 44;

const FLOATING_CONTROL_HEIGHT = 48;
const LEGACY_FLOATING_CLEARANCE = 108;

/** Paseo 0.21.2+ reserves the floating bar's height below the plugin view. Older compact
 * native hosts can extend the view under the bar, so reserve clearance when it reaches that zone. */
export function floatingClearance(spaceBelowSidebar: number): number {
  return spaceBelowSidebar >= FLOATING_CONTROL_HEIGHT ? 0 : LEGACY_FLOATING_CLEARANCE;
}

/** A row's meta line that also counts the rows below it: what stands beside the count shrinks first,
 * down to an icon and a few letters, and only then the count. */
export const BESIDE_BELOW = { minWidth: 40, belowShrink: 0.01 } as const;
