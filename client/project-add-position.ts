export type PopupAnchor = { x: number; y: number; width: number; height: number };

/** Anchor the popup to the + button, flipping above it when near the viewport bottom. */
export const PROJECT_POPUP = { width: 184, height: 80, gap: 3 } as const;

export function projectAddPosition(anchor: PopupAnchor | null, viewportWidth: number, viewportHeight: number, height: number = PROJECT_POPUP.height, preferredWidth: number = PROJECT_POPUP.width) {
  const width = Math.max(0, Math.min(preferredWidth, viewportWidth - 16));
  const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max));
  const left = anchor ? clamp(anchor.x + anchor.width - width, viewportWidth - width - 8) : Math.max(8, (viewportWidth - width) / 2);
  const preferredTop = anchor ? anchor.y + anchor.height + PROJECT_POPUP.gap : (viewportHeight - height) / 2;
  const top = clamp(anchor && preferredTop + height + 8 > viewportHeight ? anchor.y - height - PROJECT_POPUP.gap : preferredTop, viewportHeight - height - 8);
  return { left, top, width };
}
