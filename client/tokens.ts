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

/** In the compact native app (iOS, Android) Paseo floats its own buttons (search, settings, ⋯ and +) over the bottom of
 * the sidebar, about 100pt tall with their margin. Whatever sits at the sidebar's bottom keeps this
 * much room below it so the buttons never cover it. The SDK reports no inset, so it is measured. */
export const COMPACT_FLOATING_CLEARANCE = 108;

/** Room under whatever sits at the sidebar's bottom: Paseo's floating buttons cover it only in the
 * compact native app; the web client docks its buttons in a bar below the sidebar. */
export function floatingClearance(layout: { compact: boolean; platform: "ios" | "android" | "web" }): number {
  return layout.compact && layout.platform !== "web" ? COMPACT_FLOATING_CLEARANCE : SPACE.sm;
}
