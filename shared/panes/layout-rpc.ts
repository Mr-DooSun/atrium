import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { parsePanes, parsePaneWidths, serializePanes, PANE_MIN_WIDTH, PANE_MAX_WIDTH } from "./layout";
import { parseTiles, serializeTiles, reconcileTiles, resolveFocusedKey } from "./tiles";

const MAX_TEXT = 1_000_000;
const MAX_PANES = 1000;
const MAX_KEY = 4096;

export const paneLayoutSchema = z.strictObject({
  version: z.literal(1),
  panes: z.string().max(MAX_TEXT),
  tiles: z.string().max(MAX_TEXT),
  focusedKey: z.string().min(1).max(MAX_KEY).nullable(),
});
export type PaneLayout = z.infer<typeof paneLayoutSchema>;

const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const paneLayoutSnapshotSchema = z.strictObject({
  hostId: z.string().min(1).max(256),
  revision: revisionSchema,
  layout: paneLayoutSchema.nullable(),
});
export type PaneLayoutSnapshot = z.infer<typeof paneLayoutSnapshotSchema>;
export const paneLayoutSetResultSchema = paneLayoutSnapshotSchema.extend({
  status: z.enum(["saved", "conflict"]),
});
export type PaneLayoutSetResult = z.infer<typeof paneLayoutSetResultSchema>;

export const getPaneLayout = defineRpc({
  name: "panes.layout.get",
  input: z.strictObject({}),
  output: paneLayoutSnapshotSchema,
});

export const setPaneLayout = defineRpc({
  name: "panes.layout.set",
  input: z.strictObject({ expectedRevision: revisionSchema, layout: paneLayoutSchema }),
  output: paneLayoutSetResultSchema,
});

/** Convert the two v0.10.0 localStorage entries to a complete versioned layout. */
export function migratePaneLayout(
  panesText: string | null | undefined,
  tilesText: string | null | undefined,
  focusedKey: string | null = null,
): PaneLayout {
  const panes = parsePanes(panesText).filter(p => p.hostId && p.id && p.key === JSON.stringify([p.hostId, p.id]));
  const tiles = reconcileTiles(parseTiles(tilesText), panes.map(p => p.key));
  return {
    version: 1,
    panes: serializePanes(panes, parsePaneWidths(panesText)),
    tiles: serializeTiles(tiles),
    focusedKey: resolveFocusedKey(tiles, focusedKey),
  };
}

/** Client-side projection BEFORE RPC: foreign host refs, widths, tile leaves and focus never go on the wire. */
export function projectPaneLayout(layout: PaneLayout, hostId: string): PaneLayout {
  const panes = parsePanes(layout.panes).filter(p => p.hostId === hostId && p.id && p.key === JSON.stringify([hostId, p.id]));
  const tiles = reconcileTiles(parseTiles(layout.tiles), panes.map(p => p.key));
  return {
    version: 1,
    panes: serializePanes(panes, parsePaneWidths(layout.panes)),
    tiles: serializeTiles(tiles),
    focusedKey: resolveFocusedKey(tiles, layout.focusedKey),
  };
}

/** Strict snapshot validation, unlike the forgiving localStorage parser. Pass the owning host ID
 * at every daemon boundary; omission is exclusively for device-local mixed-host named views.
 * Never accept unknown
 * leaves, duplicate refs, non-canonical keys, invalid proportions or extra tuple payloads.
 * In particular, do not silently filter a remote-host payload at the daemon. */
export function validatePaneLayout(layout: unknown, hostId?: string): layout is PaneLayout {
  const parsed = paneLayoutSchema.safeParse(layout);
  if (!parsed.success || hostId === "") return false;
  try {
    const { panes, tiles, focusedKey } = parsed.data;
    const refs: unknown = JSON.parse(panes);
    if (!Array.isArray(refs) || refs.length > MAX_PANES) return false;
    const keys = new Set<string>();
    for (const ref of refs) {
      if (!Array.isArray(ref) || (ref.length !== 3 && ref.length !== 4)) return false;
      const [host, id, key, width] = ref;
      if (typeof host !== "string" || !host || host.length > 256 || /\s/.test(host) ||
          (hostId !== undefined && host !== hostId) || typeof id !== "string" || !id || typeof key !== "string" ||
          key.length > MAX_KEY || key !== JSON.stringify([host, id]) || keys.has(key)) return false;
      if (ref.length === 4 && (!Number.isInteger(width) || width < PANE_MIN_WIDTH || width > PANE_MAX_WIDTH)) return false;
      keys.add(key);
    }
    if (keys.size === 0 ? focusedKey !== null : focusedKey === null || !keys.has(focusedKey)) return false;
    const seen = new Set<string>();
    const visit = (value: unknown, depth: number, parentDir?: string): boolean => {
      if (depth > 32) return false;
      if (typeof value === "string") {
        if (!keys.has(value) || seen.has(value)) return false;
        seen.add(value);
        return true;
      }
      if (!Array.isArray(value) || value.length !== 3) return false;
      const [dir, children, sizes] = value;
      if ((dir !== "row" && dir !== "col") || dir === parentDir || !Array.isArray(children) ||
          children.length < 2 || children.length > MAX_PANES || !Array.isArray(sizes) ||
          sizes.length !== children.length || !sizes.every(s => typeof s === "number" && Number.isFinite(s) && s > 0)) return false;
      // Legacy compact serializer rounds to four decimals per child.
      if (Math.abs(sizes.reduce((sum, n) => sum + n, 0) - 1) > children.length * 0.00005 + 1e-8) return false;
      return children.every(child => visit(child, depth + 1, dir));
    };
    const root: unknown = JSON.parse(tiles);
    return (root === null ? keys.size === 0 : visit(root, 0)) && seen.size === keys.size;
  } catch {
    return false;
  }
}
