// A small popup anchored to the button that opened it, like the + menu: no title bar, closes when
// the backdrop is pressed, flips above the button near the bottom of the screen, and scrolls inside
// when its content is taller than the window.
import { useRef, useState, type ReactNode } from "react";
import { Modal as NativeModal, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import type { PopupAnchor } from "./project-add-position";
import type { Palette } from "./theme";
import { RADIUS, SPACE } from "./tokens";

const GAP = 3;
const EDGE = 8;

/** Where the popup goes: under the anchor (above when there is no room), lined up with the
 * anchor's start or end edge, and always inside the window. Centered when nothing was measured. */
export function popupPosition(anchor: PopupAnchor | null, viewport: { width: number; height: number }, size: { width: number; height: number }, align: "start" | "end") {
  const width = Math.max(0, Math.min(size.width, viewport.width - EDGE * 2));
  const height = Math.min(size.height, viewport.height - EDGE * 2);
  const clamp = (value: number, max: number) => Math.max(EDGE, Math.min(value, max));
  if (!anchor) return { left: Math.max(EDGE, (viewport.width - width) / 2), top: Math.max(EDGE, (viewport.height - height) / 2), width };
  const left = clamp(align === "start" ? anchor.x : anchor.x + anchor.width - width, viewport.width - width - EDGE);
  const below = anchor.y + anchor.height + GAP;
  const top = clamp(below + height + EDGE > viewport.height ? anchor.y - height - GAP : below, viewport.height - height - EDGE);
  return { left, top, width };
}

/** Open/close state plus the anchor measured from `ref` when the popup opens. */
export function usePopup() {
  const ref = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<PopupAnchor | null>(null);
  const show = () => {
    setAnchor(null);
    setOpen(true);
    ref.current?.measureInWindow?.((x, y, width, height) => {
      if (width > 0 && height > 0) setAnchor({ x, y, width, height });
    });
  };
  return { ref, open, anchor, show, close: () => setOpen(false) };
}

export function PopupMenu({ open, anchor, onClose, closeLabel, label, role = "menu", width = 264, align = "end", p, children }: {
  open: boolean;
  anchor: PopupAnchor | null;
  onClose(): void;
  /** Accessibility label of the backdrop, which closes the popup. */
  closeLabel: string;
  label: string;
  role?: "menu" | "radiogroup";
  width?: number;
  align?: "start" | "end";
  p: Palette;
  children: ReactNode;
}) {
  const viewport = useWindowDimensions();
  const [height, setHeight] = useState(200);
  if (!open) return null;
  return (
    <NativeModal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
          onPress={onClose}
          style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
        />
        <View
          accessibilityRole={role}
          accessibilityLabel={label}
          accessibilityViewIsModal
          onLayout={({ nativeEvent }) => {
            const measured = Math.ceil(nativeEvent.layout.height);
            if (measured > 0) setHeight(measured);
          }}
          style={{
            position: "absolute",
            ...popupPosition(anchor, viewport, { width, height }, align),
            maxHeight: viewport.height - EDGE * 2,
            padding: SPACE.xs,
            backgroundColor: p.hover,
            borderWidth: 1,
            borderColor: p.guide,
            borderRadius: RADIUS.md,
            shadowColor: "#000",
            shadowOpacity: 0.2,
            shadowRadius: 7,
            shadowOffset: { width: 0, height: 3 },
          }}
        >
          <ScrollView style={{ flexGrow: 0 }}>{children}</ScrollView>
        </View>
      </View>
    </NativeModal>
  );
}
