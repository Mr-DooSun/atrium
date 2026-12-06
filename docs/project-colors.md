# Project colors

Design spec. Status: **implemented in stage 2** (palette, `projectColor`/`projectColorIndex`,
`ProjectTile`, sidebar header, hidden-project list, pane place line). Stage 3 (user-chosen colors,
§8) is **not built**: the `override` parameter exists, but nothing passes one yet. The decisions
on the open questions are recorded in §10.

A project gets one color. The project's sidebar header and every pane of that project's sessions
show that color in the same mark, so the user can match a pane to its sidebar project at a glance.
Whitebox colors each panel (`panelColor` in `renderer/terminal-workspace.js`). Atrium has one pane
per session, so the color belongs to the project instead.

## 0. Summary of decisions

| Topic | Decision |
|---|---|
| Mark | A **project tile**: a filled rounded square with the project's first letter. The same shape in the sidebar (16 px) and in panes (14 px). |
| Sidebar | The tile sits between the chevron and the name in `ProjectRow`. The chevron stays. |
| Pane | The tile sits before the project name on the place line (`WorkspacePlace`). Nothing else in the pane is colored. No border, band, divider or composer outline. |
| Palette | 8 dusty colors per theme: OKLCH chroma 0.07, against ≥ 0.10 for every existing color. Light-theme tiles are darker than any existing light color. |
| Text on tile | `readableOn(color)` gives black on every dark-theme tile and white on every light-theme tile. Contrast is ≥ 5.16:1. |
| Collisions | Plain hash of `projectOrderKey(hostId, rootPath)`. The letter separates most same-color pairs, and stage 3's user-chosen color fixes the rest. |
| Override | A palette **index** (0–7), not a hex value. |
| New strings | None in stage 2. The tile is decorative. Stage 3 keys are listed in §7. |

## 1. Existing color meanings (must not change)

| Meaning | Where | Shapes it already uses |
|---|---|---|
| Family (parent–child panes) | `FAMILY_COLORS` / `familyColor`, `client/panes/screen.tsx:53`. The same 8 hexes in both themes. | 2 px band line above panes, 8 px link dot between panes, wide pill badge ("Family · N", radius 10) in the band, **whole pane border** (3 px top). |
| Worktree | `WORKTREE` (`client/theme.ts`) / `worktreeColor` (`client/look.ts`). | 3 px vertical bar on a row's left edge (`WorktreeBar`), icon + branch text, outlined folder chip (`WorktreeBadge`), branch names in `BranchesBelow` (`nested-sidebar.tsx:1660`). |
| Status | `DOT` in `client/theme.ts` → `p.running/warning/danger/success`. | 6 px dot, spinning ring, `CircleAlert` icon (`StatusMark`, 16 × 20 slot). `+n/-n` diff text. Send button fill (`p.running`). |

**Free shape:** no existing mark is a filled *square* with a *single letter*. The family pill is the
nearest relative: filled, with text in `readableOn`. It differs in every other way. It is a wide
pill (radius = half its height) that holds a word, and it lives in the band *above* the pane. The
tile is a 14/16 px square (radius 4) with one letter, and it lives *inside* the header on the place
line. Paseo's own sidebar draws a project tile where Atrium draws its chevron (see the `ProjectRow`
doc comment), so a tile is already Paseo's word for "project".

## 2. Palette

### 2.1 Values

The colors are built in OKLCH at chroma **0.07**. Hues are spread around the wheel, and lightness
alternates between neighbours so that hue-adjacent colors also differ in lightness. Slot *i* has
the same hue in both themes, so a project keeps its slot when the theme changes.

| # | Name | Dark | Light | Hue |
|---|---|---|---|---|
| 0 | rose  | `#ecb2be` | `#764450` | 5° |
| 1 | clay  | `#c9987d` | `#8d6046` | 50° |
| 2 | sand  | `#d6c390` | `#645323` | 90° |
| 3 | moss  | `#96ae7f` | `#5e7448` | 130° |
| 4 | sage  | `#9accaa` | `#336144` | 155° |
| 5 | teal  | `#71afc3` | `#377588` | 220° |
| 6 | slate | `#aec4f3` | `#42547c` | 265° |
| 7 | mauve | `#b997c0` | `#7e5f85` | 320° |

Dark lightness (OKLCH L) is 0.82 / 0.72 alternating, except sage at 0.80, which keeps it away from
worktree `#73daca`. Light lightness is 0.45 / 0.53 alternating.

### 2.2 Contrast

WCAG 2.x ratios. "Letter" is the glyph color `readableOn()` picks. The backgrounds are assumed
values (see "Could not check"): dark `#101010` / `#1c1c1e` / `#262626`, light `#ffffff` /
`#f4f4f5` / `#ececec`.

| # | Dark letter | Dark letter ratio | Dark tile vs bg | Light letter | Light letter ratio | Light tile vs bg |
|---|---|---|---|---|---|---|
| 0 rose  | black | 11.68 | 10.58 / 9.46 / 8.42 | white | 7.74 | 7.74 / 7.04 / 6.55 |
| 1 clay  | black | 8.27  | 7.49 / 6.70 / 5.96  | white | 5.39 | 5.39 / 4.91 / 4.56 |
| 2 sand  | black | 12.07 | 10.93 / 9.78 / 8.70 | white | 7.49 | 7.49 / 6.81 / 6.34 |
| 3 moss  | black | 8.66  | 7.84 / 7.01 / 6.24  | white | 5.16 | 5.16 / 4.70 / 4.37 |
| 4 sage  | black | 11.59 | 10.50 / 9.39 / 8.35 | white | 7.16 | 7.16 / 6.51 / 6.06 |
| 5 teal  | black | 8.62  | 7.81 / 6.99 / 6.21  | white | 5.17 | 5.17 / 4.70 / 4.38 |
| 6 slate | black | 11.99 | 10.86 / 9.71 / 8.64 | white | 7.52 | 7.52 / 6.85 / 6.37 |
| 7 mauve | black | 8.25  | 7.48 / 6.68 / 5.95  | white | 5.44 | 5.44 / 4.95 / 4.60 |

- The letter passes AA for small text (≥ 4.5:1) on every tile. The worst case is light moss at 5.16.
- The tile passes WCAG 1.4.11 non-text contrast (≥ 3:1) against every assumed surface, including
  hover/pressed. The worst case is light moss on `#ececec` at 4.37.
- **readableOn:** never hard-code the letter color. Call `readableOn(color)` from
  `client/panes/layout.ts`. For these 16 colors it always returns black on dark-theme tiles and
  white on light-theme tiles. Computing it keeps that true if a value is tuned later. The same
  function already picks the family pill's text, so both filled marks follow one rule.

### 2.3 Why the tiles stay distinct from family, worktree and status colors

1. **Chroma register.** Every existing color has OKLCH chroma 0.10–0.23: family 0.10–0.19,
   worktree 0.10–0.19, status 0.12–0.23. Every project color is 0.07. Shown side by side, project
   tiles read as "dusty / muted" and everything else reads as "vivid". This is the main color cue.
2. **Lightness (light theme).** Project tiles are L 0.45–0.53. Every existing light color is
   L 0.56–0.70. The tiles are the darkest colored marks in the light UI.
3. **Lightness (dark theme).** Tiles are L 0.72–0.82, above family (0.60–0.70) but overlapping
   worktree and status (0.72–0.82). In the dark theme, chroma and shape carry the difference.
4. **Measured distance** (OKLab ΔE, nearest pair):

   | Theme | Nearest family | Nearest worktree | Nearest status | Closest pair inside project palette |
   |---|---|---|---|---|
   | dark  | 0.078 | 0.054 (sage–`#73daca`, sand–`#e0af68`, slate–`#7dcfff`) | 0.078 (clay–warning) | 0.078 (sand–sage) |
   | light | 0.111 | 0.064 (teal–`#1c82b0`) | 0.107 | 0.075 (sand–sage) |

   For comparison, the closest pair inside the worktree palette is 0.061 (dark) / 0.083 (light),
   and inside the family palette 0.084. So project colors are about as far from the worktree
   colors as worktree colors are from each other. Color alone does not separate them, and it
   should not have to.
5. **Shape and position do the rest.** Each meaning has its own shape in its own place:

   | Mark | Shape | Place |
   |---|---|---|
   | Project | filled square, one letter | sidebar header between chevron and name; pane place line |
   | Family | line, 8 px dot, wide pill with a word, pane border | band above the pane; pane edge |
   | Worktree | 3 px vertical bar, icon + branch text, outlined chip | sidebar session rows only |
   | Status | 6 px dot, ring, alert icon | 16 px status slot of a row; pane header right side |

   Nothing ever colors a pane border, the header divider, the band or the composer with the
   project color.

## 3. Sidebar (`ProjectRow`, `client/nested-sidebar.tsx` ~1710)

### 3.1 Choice: first-letter tile, between chevron and name

- **Not a dot.** A small colored dot is the status vocabulary (`StatusMark`: 6 px dot), and the
  collapsed header already shows a status dot on its right. A second dot would read as status.
- **Not a bar before the name.** A thin colored vertical bar is exactly `WorktreeBar` (3 px, left
  edge of session rows), which sits a few pixels below the header.
- **Tile.** No other mark uses this shape, it matches Paseo's own project tile, and the letter
  separates two projects that hash to the same color (§5).
- **Keep the chevron.** Connector column 0 starts under the chevron's centre (`CONNECT.x0 = 16`),
  and the chevron is the fold affordance. The tile does not replace it.

### 3.2 Geometry

```
x: 0    8        24   32       48   56
   │    ├chevron─┤    ├─tile───┤    ├─ name …                      [status][hide][del][+]
   ▾ [A] atrium                                                         ●   ⊘   🗑   +
     │  ● Fix login redirect          ← depth-0 row: status slot 32–48, title from 56
     │  ○ Write docs
   ▸ [P] paseo-docs  3                                                   ●            +
```

- The `Pressable` already uses `gap: 8`. Insert the tile as a new child between the chevron box
  and the name `Text`:
  `<ProjectTile project={reference} p={p} size={16} />`.
- Result: the tile occupies x 32–48, the same column as depth-0 rows' status slot (`slotX(0)`).
  The name starts at x 56, aligned with depth-0 row titles. The name loses 24 px of width. It
  already truncates (`numberOfLines={1}`, `flexShrink: 1`), and the tile never shrinks.
- Tile: 16 × 16, `borderRadius: 4`, fill = project color. The letter is `fontSize: 10`,
  `lineHeight: 16`, `fontWeight: "700"`, centred, `selectable={false}`, color
  `readableOn(fill)`.
- Accessibility: the tile is decorative (`accessible={false}`,
  `importantForAccessibility="no-hide-descendants"`). The header's label already names the
  project, and a color carries no information that the name does not.
- Hover, pressed and `holdsActive` (bold name) do not change the tile.

### 3.3 States

| State | Tile |
|---|---|
| Open | As above. |
| Collapsed | Unchanged. The chevron turns to `ChevronRight`. The hidden count and the urgent status mark stay where they are (count after the name, status at `right: 38`). |
| Reorder mode | The chevron becomes `GripVertical`. The tile stays, so the user can recognize the projects they are moving. The up/down `MoveButton`s on the right are unchanged. During a drag the tile moves with the header. |
| Compact (phone) | Unchanged. A long press opens `ProjectMenu` as today. |
| Several hosts | Each host's copy of the same folder is its own project, so it may have a different tile color, which is intended (§6.1). |

### 3.4 Hidden-project list (`client/hide-project.tsx`, `HiddenProjectRow`)

Panes of a hidden project still show their tile, so the hidden list shows the tile too. That way
the user can find which hidden project a pane belongs to.

- Before the name: `<ProjectTile project={ref} p={p} size={16} faded />`. Use row `gap: 8` and
  keep `paddingLeft: 30`, so the tile lines up under the "Hidden projects" row's `EyeOff` icon and
  the name roughly under its label.
- `faded` = `opacity: 0.5`. The whole row is muted, and the tile follows.
- Getting the ref: the row already runs `useProjects({ where: … hostId/projectId …, groupBy:
  displayName })`. Take `items[0]` of that same group as the `ProjectRef`. Do not add a second query.
- Project no longer on its host (name shows `hiddenMissing`): there is no root path, so there is
  no color. Render a 16 px empty `View` so names stay aligned.

## 4. Panes (`client/panes/pane.tsx`)

### 4.1 Position: tile before the project name on the place line

`WorkspacePlace` already prints `project · workspace` in 11 px muted text under the title, and
exists so a pane can be matched to its sidebar row. The tile goes at the start of that line, so a
pane shows "tile + project name" just as the sidebar header does.

- `WorkspacePlace` becomes a row: `flexDirection: "row"`, `alignItems: "center"`, `gap: 4`,
  `minWidth: 0`. Its children are `<ProjectTile project={projectRef} p={p} size={14} faded={gone} />`
  (`flexShrink: 0`) and then the existing `Text` (`flexShrink: 1`, `numberOfLines={1}`).
- Pane tile: 14 × 14, `borderRadius: 4`, letter `fontSize: 9`, `lineHeight: 14`,
  `fontWeight: "700"`. Same component, smaller size.
- The project ref comes from the workspace snapshot:
  `useWorkspace(workspace, (w) => w.project, (a, b) => a?.key === b?.key)`. Resolving the color
  through the **project** snapshot (`pr.hostId`, `pr.rootPath`) guarantees the same input the
  sidebar uses (it keys on `pr.rootPath` from `useProjects`, `nested-sidebar.tsx:272`). Do not
  use `w.projectRootPath`.
- The tile shows even when the dedup in `WorkspacePlace` drops the project name (project name ==
  workspace name). It shows as long as there is a project ref.

**Rejected positions** (they reuse the family's vocabulary):
- Composer focus outline: a colored rounded-rect stroke inside a colored rounded-rect pane border
  is the family border's shape. Focus also conventionally uses the accent color, not a category
  color.
- Header bottom divider or a top strip: a colored horizontal line is the family band line.
- Any pane border: forbidden by the brief, and it clashes with the family border.

### 4.2 Diagram: first pane of a 2-pane family, row layout

```
 Legend:  ═ ║ ━ ● (Family·2) = FAMILY color      [A] = PROJECT color tile      ◉ = STATUS color
          ─ │ = p.guide (neutral)                 plain text = foreground / muted

   (Family · 2)━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━●━━━━   ← band, PANE_BAND 24 px
 ╔══════════════════════════════════════════════════════════════════╗   ← 3 px top border (family)
 ║ ⋮⋮ ✳ Fix login redirect                       ◉  ‹  ›  ↗  ✕     ║   ← grip, provider, title, status
 ║      [A] atrium · feat/login                                     ║   ← place line: project tile first
 ║      ↳ Sub-agent of Plan the refactor                            ║
 ╟──────────────────────────────────────────────────────────────────╢   ← header divider: p.guide
 ║  …timeline rows…                                                 ║
 ║                                                                  ║
 ╟──────────────────────────────────────────────────────────────────╢
 ║ ┌──────────────────────────────────────────────────────┐ ┌──┐   ║   ← composer: p.guide border
 ║ │ Message…                                             │ │↑ │   ║
 ║ └──────────────────────────────────────────────────────┘ └──┘   ║
 ╚══════════════════════════════════════════════════════════════════╝   ← 1 px sides/bottom (family)
```

The family color frames the pane (outside, edges). The project color is one 14 px filled square
inside the header, next to the project's name. They never touch or nest. A pane without a family
has a 1 px `p.guide` border and the same tile.

### 4.3 States

| Pane state | Look |
|---|---|
| Normal | As in 4.2. |
| Tiled layout (`band={false}`) | No band and no pill. Family border unchanged. Tile unchanged. |
| Compact (phone, one pane per page) | Same header. The place line truncates its text first, and the tile (`flexShrink: 0`) always stays visible. No extra mark: the sidebar is not on screen at the same time, but the tile still matches the sidebar the user just left. |
| `OtherHostNotice` (agent on another host) | The header is the same, and the tile shows the color of the project **on that host**, matching that host's section in the sidebar. The notice body is unchanged and gets no tile. If the other host is offline, the agent snapshot is missing, `PlaceLine` is not mounted, so there is no tile. |
| Gone, agent still in snapshot (server `refused`) | `PlaceLine` stays mounted. Tile rendered with `faded` (`opacity: 0.4`), matching the muted title and the `Archive` icon. |
| Gone, agent missing from snapshot | `PlaceLine` is not mounted today, so there is no tile. Do **not** add a "last known project" memory in this feature. |
| Dragging (`opacity 0.45`) | Inherits the pane's opacity. Nothing special. |

## 5. Collision policy

**Recommendation: plain hash.** `index = fnv1a(projectOrderKey(hostId, rootPath)) % 8`, the same
FNV-1a that `worktreeColor` uses.

Why not Whitebox-style least-used-first:
- A project's color would depend on the whole set of projects, so it **changes when projects are
  added or removed**. Worse, it changes when **a host goes offline or online** (its projects leave
  the snapshot), and when a project is **hidden** if hidden projects are excluded. A color that
  moves defeats "recognize at a glance".
- The sidebar and the panes screen would have to compute it over exactly the same set: the same
  chat-folder filter, the same hidden list, the same host order. That couples `pane.tsx` to the
  sidebar's filtering. A hash needs one project's key and nothing else.
- Whitebox colors short-lived panels. Projects live for months, so stability is worth more.

Cost of the hash, stated plainly: with 8 colors, the chance that **some** two of *n* projects share
a color is 34 % for n = 3, 80 % for n = 5 and 99.8 % for n = 8. Same-color collisions are the norm.
Mitigations:
1. The tile carries the first letter, so two same-colored projects usually still differ
   (color × letter).
2. Stage 3 lets the user pick a color per project (`override`), which removes any collision that
   matters.
3. Optional stage 3 extension: when a project first gets a stored color, pick the least-used
   index at that moment and **persist** it in `projectColors`. You get least-used-first without the
   drift, because it never recomputes. This is not part of stages 1–2.

## 6. API (core, `client/theme.ts` and `client/look.ts` plus a new `client/project-tile.tsx`)

### 6.1 `client/theme.ts` and `client/look.ts`

`Palette`, `PROJECT_COLORS` and `palette()` are in `client/theme.ts` (a file Atrium Toolbox shares,
see `scripts/plugins.ts`); `hash`, `projectColorIndex` and `projectColor` are in `client/look.ts`,
which re-exports the theme.

```ts
import { projectOrderKey } from "../shared/project-order";

export interface Palette {
  // …existing fields…
  /** Colors a project is told apart by, in the current theme; see `projectColor`. Slot i is the
   *  same hue in both themes. */
  projects: readonly string[];
}

/**
 * Dusty, low-chroma colors (OKLCH C 0.07), so they never read as a family, worktree or status color
 * (all C >= 0.10). Light-theme values are darker than every other light color. Slot i has the same
 * hue in both lists. Named PROJECT_COLORS because `PROJECT` already holds the header spacing.
 */
const PROJECT_COLORS = {
  dark: ["#ecb2be", "#c9987d", "#d6c390", "#96ae7f", "#9accaa", "#71afc3", "#aec4f3", "#b997c0"],
  light: ["#764450", "#8d6046", "#645323", "#5e7448", "#336144", "#377588", "#42547c", "#7e5f85"],
} as const;

/** FNV-1a, shared by worktreeColor and projectColorIndex. Output for worktrees must not change. */
function hash(text: string): number;

/**
 * The palette slot of a project. A valid `override` (an integer 0..p.projects.length-1, stage 3's
 * user choice) wins; anything else falls back to a hash of projectOrderKey(hostId, rootPath), so the
 * same folder on another host is hashed as a different project.
 */
export function projectColorIndex(p: Palette, hostId: string, rootPath: string, override?: number | null): number;

/** The project's color in the current theme: `p.projects[projectColorIndex(...)]`. */
export function projectColor(p: Palette, hostId: string, rootPath: string, override?: number | null): string;
```

`palette()` gains `projects: dark ? PROJECT_COLORS.dark : PROJECT_COLORS.light`.

**Changes from the brief's signature, and why:**
- `override?: number | null` is a **palette index**, not a hex value.
  - The index is theme-independent. One stored number gives the right color in light and dark,
    and stays readable with `readableOn`. A hex value would need two values per project, or would
    look wrong in one theme.
  - A user choice cannot land on a status, family or worktree hue, because it stays inside the
    dusty register.
  - Stage 3's picker shows the 8 swatches of the current theme. The stored value is just the
    swatch number.
  - Validation rule: `Number.isInteger(o) && o >= 0 && o < p.projects.length`, otherwise hash.
    Accepting `null` lets stage 3 pass a `Record` lookup result directly.
- `projectColorIndex` is added as well. Stage 3's menu needs the current slot to highlight the
  selected swatch, and tests need it to check "same slot in both themes".

### 6.2 `client/project-tile.tsx` (new file, core)

It is a component, so `look.ts` stays free of React. Both surfaces render the identical mark from
one place, and stage 3 can add override lookup here without touching sidebar or pane code.

```tsx
/** First letter or digit of a name (whole grapheme where possible), upper-cased; "#" when none. */
export function projectInitial(displayName: string): string;

/**
 * The project's colored tile: a rounded square with its first letter, in the project's color.
 * Decorative (hidden from screen readers): the name next to it is the label. Renders nothing while
 * the project snapshot is unavailable.
 */
export function ProjectTile(props: {
  project: ProjectRef;
  p: Palette;
  /** 16 in the sidebar, 14 in panes. */
  size: 14 | 16;
  /** Muted rows (hidden list) and gone panes. */
  faded?: boolean;
}): JSX.Element | null;
```

Implementation notes:
- `useProject(project, (pr) => ({ hostId: pr.hostId, rootPath: pr.rootPath, name: pr.displayName }), shallowEqual)`.
- `projectInitial`: take the first `\p{L}|\p{N}` match (`/[\p{L}\p{N}]/u`), so `_project` → `P`
  and `.dotfiles` → `D`. Upper-case it with `toLocaleUpperCase()`. Hangul and kanji stay as one
  character (`아`, `漢`).
- Faded opacity: 0.5 when `size === 16` (hidden list), 0.4 when `size === 14` (gone pane), or a
  single `fadedOpacity` constant if the implementer prefers one value. Pick one and state it in
  the comment.
- `readableOn` is imported from `./panes/layout`. Leave it where it is, because moving it would
  touch `pane.tsx` and `screen.tsx`.
- In stage 2 the tile passes no override. In stage 3 it reads `projectColors` (§8) internally,
  so callers do not change.

### 6.3 What callers import and call

| Caller | Import | Call |
|---|---|---|
| `ProjectRow` | `ProjectTile` from `./project-tile` | `<ProjectTile project={reference} p={p} size={16} />` between the chevron box and the name. |
| `HiddenProjectRow` | `ProjectTile` from `./project-tile` | `<ProjectTile project={ref} p={p} size={16} faded />`, or a 16 px spacer when there is no ref. |
| `WorkspacePlace` (pane) | `ProjectTile` from `../project-tile` | `<ProjectTile project={projectRef} p={p} size={14} faded={!!gone} />` |

Nobody outside core calls `projectColor` directly in stage 2.

## 7. Strings

- **Correction to the brief:** pane text lives in `panesText` in **`client/chat-strings.ts`**, not
  in `client/sidebar-strings.ts`. Sidebar text is `sidebarText` in `client/sidebar-strings.ts`.
  Both cover en, ko, ja, zh-CN/zh, es, fr, pt-BR/pt, ru and ar.
- **Stage 2 adds no strings.** The tile is decorative, and both places already say the project's
  name.
- Stage 3 keys, for `sidebarText`. They are listed so the menu can plug in, but are **not** added in
  stage 2:

  | Key | English |
  |---|---|
  | `projectColor` | `Change color` |
  | `projectColorTitle` | `Color for {{name}}` |
  | `projectColorAuto` | `Automatic` |
  | `projectColorSwatch` | `Color {{n}} of {{total}}` |
  | `projectColorFailed` | `Couldn't save the project color` |

## 8. Stage 3 hook-in (for reference, not built now)

- `shared/project-order.ts`: `getProjectOrder` output gains
  `projectColors: z.record(z.string().min(1), z.number().int().min(0).max(7)).default({})`, keyed
  by `projectOrderKey`. Add a `setProjectColor({ key, index: number | null })` RPC, where `null`
  goes back to automatic.
- `ProjectTile` reads the map from the existing `PROJECT_ORDER_KEY` query and passes
  `override = map[projectOrderKey(hostId, rootPath)]`.
- `ProjectMenu` gains a `Palette`-icon item `projectColor` that opens a swatch row: 8 tiles plus
  "Automatic". On desktop the same item goes in a hover button or a context menu (to be decided in
  stage 3). The modal's `Folder` icon can become the tile.

## 9. Work split for stage 2

The three files sets are disjoint. Sidebar and pane code against the signatures in §6, so they can
start at the same time as core. If core has not landed, stub `ProjectTile` locally and do not
commit the stub.

### core
- `client/theme.ts`: `PROJECT_COLORS`, `Palette.projects`, the `palette()` field.
- `client/look.ts`: a shared `hash()` (keep `worktreeColor` output byte-identical),
  `projectColorIndex`, `projectColor`.
- `client/project-tile.tsx` (new): `projectInitial`, `ProjectTile`.
- `tests/project-color.test.ts` (new), using the `theme()` helper pattern from
  `tests/worktree-badge.test.ts`:
  - Both lists have 8 distinct valid hexes, and none equals a status or worktree color.
  - `readableOn(c)` contrast is ≥ 4.5 for every color, in both themes.
  - The same `(host, root)` gives the same index, and the index is the same in both themes.
  - The key is `projectOrderKey`: hashing `projectOrderKey(h, r)` directly gives the same index.
  - A valid override wins. `-1`, `8`, `1.5`, `NaN` and `null` fall back to the hash.
  - `projectInitial`: `"atrium"`→`A`, `"_project"`→`P`, `"아트리움"`→`아`, `""`→`#`.
  - `worktreeColor` results are unchanged after the hash refactor.

### sidebar (owns `client/nested-sidebar.tsx` → `ProjectRow` only; `client/hide-project.tsx` → `HiddenProjectRow` only; `client/sidebar-strings.ts`)
- Insert the tile in `ProjectRow` (§3.2). No other change to that row's layout. The right-side
  `paddingRight` stays.
- Insert the tile or spacer in `HiddenProjectRow` (§3.4). This goes slightly beyond "ProjectRow
  only". It is the only other sidebar surface with a project name, and no other worker touches
  `hide-project.tsx`. If the orchestrator wants it out of scope, the hidden list simply shows no
  tile.
- `sidebar-strings.ts`: no changes in stage 2.

### pane (owns `client/panes/pane.tsx` only)
- `PlaceLine` takes `gone` and passes it down. `Pane` passes `gone !== null`.
- `WorkspacePlace`: select the project ref (key equality), wrap the line in a row and render the
  tile (§4.1).
- Do not touch the border, band, divider, composer, `OtherHostNotice` or `screen.tsx`.
- `chat-strings.ts`: no changes in stage 2.

## 10. Decisions on the open questions

Both questions were answered by the user before stage 2.

1. **Chat-folder projects: panes show a tile.** The sidebar hides Atrium's chat folder
   (`isChatFolder`), but its sessions can be opened in panes. Those panes show a tile like any
   other pane, even though no sidebar header matches it. This needs no RPC for `chatDir` in
   `pane.tsx`, and `ProjectTile` has no `hideFor` option.
2. **Hidden-project list: included.** `HiddenProjectRow` shows the faded 16 px tile (§3.4), so a
   pane of a hidden project can be traced back to that list. A project that is gone from its host
   gets a 16 px spacer instead.

Implementation notes that settle choices this spec left open:

- Faded opacity uses two values (§6.2): 0.5 for the 16 px tile in the hidden list and 0.4 for the
  14 px tile on a gone pane.
- Stage 2 added no strings (§7), and family, worktree and status colors are unchanged.
