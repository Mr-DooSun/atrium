// The card that follows the pointer while a session is dragged from the sidebar toward the panes.
//
// It lives in the page itself, as a plain element on `document.body`, not in a React tree: the
// sidebar sits in a transformed, clipped container, so anything it renders (even
// `position: fixed`) is cut off at its edge. On the body the card crosses the sidebar's edge and
// moves over the panes screen as one object, and a pointer move only moves it (no React render).
// Web only; elsewhere there is no drag out of the sidebar, and this does nothing.
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { getSessionDrag, getSessionDragPoint, subscribeSessionDragPoint, type SessionDragPoint } from "./drop-bus";

/** Distance from the pointer to the card's top-left corner, so the card never hides the target. */
export const GHOST_OFFSET = { x: 14, y: 10 };

export type GhostHint = "dropHere" | "dropToPanes" | "noRoom" | null;

/**
 * How the card looks for a pointer: where it sits, and what letting go would do. Over a drop
 * zone it opens the session there; back over the sidebar (`cancel`) it does nothing, so the card
 * dims and says nothing; anywhere else it opens the panes screen with the session.
 */
export function ghostLook(
  point: SessionDragPoint,
  cancel: boolean,
): { left: number; top: number; hint: GhostHint; active: boolean; refused: boolean; opacity: number } {
  const refused = !cancel && point.overZone && point.refused === true;
  return {
    left: point.x + GHOST_OFFSET.x,
    top: point.y + GHOST_OFFSET.y,
    hint: cancel ? null : refused ? "noRoom" : point.overZone ? "dropHere" : "dropToPanes",
    active: point.overZone && !cancel && !refused,
    refused,
    opacity: cancel ? 0.55 : 1,
  };
}

/** Just the DOM this file touches; the plugin compiles without the DOM library. */
interface GhostElement {
  style: Record<string, string>;
  textContent: string | null;
  appendChild(child: GhostElement): GhostElement;
  remove(): void;
  setAttribute(name: string, value: string): void;
}
interface GhostDocument {
  body: GhostElement | null;
  createElement(tag: string): GhostElement;
}

function pageDocument(): GhostDocument | null {
  if (Platform.OS !== "web") return null;
  const doc = (globalThis as { document?: GhostDocument }).document;
  return doc?.body ? doc : null;
}

interface Labels {
  untitled: string;
  dropHere: string;
  dropToPanes: string;
  noRoom: string;
}

/** Builds, moves and removes the card for the drags of one sidebar. */
class Ghost {
  private card: GhostElement | null = null;
  private hint: GhostElement | null = null;
  private lastHint: GhostHint | "unset" = "unset";
  private lastTone: string | null = null;

  constructor(
    private readonly doc: GhostDocument,
    private p: Palette,
    private labels: Labels,
    private readonly inside: (x: number) => boolean,
  ) {}

  setLook(p: Palette, labels: Labels) {
    this.p = p;
    this.labels = labels;
    this.lastHint = "unset";
    this.lastTone = null;
  }

  update(point: SessionDragPoint | null) {
    const drag = getSessionDrag();
    if (!point || !drag) return this.hide();
    if (!this.card) this.show(drag.title);
    const look = ghostLook(point, this.inside(point.x));
    const card = this.card!;
    card.style.transform = `translate(${look.left}px, ${look.top}px)`;
    card.style.opacity = String(look.opacity);
    const tone = look.refused ? this.p.danger : look.active ? this.p.running : null;
    if (tone !== this.lastTone) {
      this.lastTone = tone;
      card.style.borderColor = tone ?? this.p.guide;
      this.hint!.style.color = tone ?? this.p.muted;
    }
    if (look.hint !== this.lastHint) {
      this.lastHint = look.hint;
      this.hint!.textContent = look.hint ? this.labels[look.hint] : "";
      this.hint!.style.display = look.hint ? "block" : "none";
    }
  }

  private show(title: string | undefined) {
    const { doc, p } = this;
    const card = doc.createElement("div");
    card.setAttribute("aria-hidden", "true");
    card.setAttribute("data-atrium-drag-ghost", "");
    Object.assign(card.style, {
      position: "fixed",
      left: "0px",
      top: "0px",
      zIndex: "2147483647",
      pointerEvents: "none",
      maxWidth: "280px",
      boxSizing: "border-box",
      padding: "7px 12px",
      borderRadius: "8px",
      border: `1px solid ${p.guide}`,
      background: p.background,
      color: p.foreground,
      boxShadow: "0 8px 24px rgba(0,0,0,0.32)",
      fontFamily: "inherit",
      // Lifts in: starts a bit small and clear, the transition below brings it up.
      scale: "0.92",
      transition: "scale 140ms ease-out, opacity 140ms ease-out, border-color 120ms",
      willChange: "transform",
    });
    const titleEl = doc.createElement("div");
    Object.assign(titleEl.style, { fontSize: "13px", fontWeight: "500", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
    titleEl.textContent = title || this.labels.untitled;
    const hintEl = doc.createElement("div");
    Object.assign(hintEl.style, { fontSize: "11px", marginTop: "1px", whiteSpace: "nowrap", color: p.muted });
    card.appendChild(titleEl);
    card.appendChild(hintEl);
    doc.body!.appendChild(card);
    this.card = card;
    this.hint = hintEl;
    this.lastHint = "unset";
    this.lastTone = null;
    // Next frame, so the starting scale is painted before it grows.
    const raf = (globalThis as { requestAnimationFrame?(cb: () => void): number }).requestAnimationFrame;
    (raf ?? ((cb: () => void) => setTimeout(cb, 16)))(() => {
      if (this.card === card) card.style.scale = "1";
    });
  }

  hide() {
    const card = this.card;
    if (!card) return;
    this.card = this.hint = null;
    // A short fade, so the card settles instead of vanishing.
    card.style.opacity = "0";
    card.style.scale = "0.96";
    setTimeout(() => card.remove(), 150);
  }
}

/**
 * Shows the card while a session drag runs. `inside(x)` says whether a pointer at page x is back
 * over the sidebar, where letting go cancels.
 */
export function useSessionDragGhost(p: Palette, inside: (x: number) => boolean): void {
  const { t } = useTranslation(panesText);
  const labels: Labels = { untitled: t("untitled"), dropHere: t("dropHere"), dropToPanes: t("dropToPanes"), noRoom: t("noRoom") };
  const ghost = useRef<Ghost | null>(null);
  ghost.current?.setLook(p, labels);
  const latest = useRef({ p, labels, inside });
  latest.current = { p, labels, inside };
  useEffect(() => {
    const doc = pageDocument();
    if (!doc) return;
    const g = new Ghost(doc, latest.current.p, latest.current.labels, (x) => latest.current.inside(x));
    ghost.current = g;
    const stop = subscribeSessionDragPoint(() => g.update(getSessionDragPoint()));
    return () => {
      stop();
      g.hide();
      ghost.current = null;
    };
  }, []);
}
