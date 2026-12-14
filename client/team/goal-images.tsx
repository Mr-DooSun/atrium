// Goal images on the team creation screen: pick, paste or drop images under the goal, see them as
// thumbnails and remove them one by one. Picking, pasting and dropping use the page's DOM, so they
// exist on the web and in the desktop app (Electron); the native apps show saved images only.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { isTeamGoalImageMimeType, TEAM_GOAL_IMAGE_MAX_BYTES, TEAM_GOAL_IMAGE_MAX_COUNT, TEAM_GOAL_IMAGE_MIME_TYPES, TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES, type TeamGoalImage, type TeamGoalImageMimeType } from "../../shared/team/attachments";
import type { Palette } from "../theme";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { addGoalImages, base64FromDataUrl, GOAL_IMAGE_SHRINK_STEPS, goalImageNoticeKey, goalImageShrinkSize, shrunkGoalImageName, goalImageSize, goalImageUri, planGoalImageFiles, removeGoalImage, withGoalImageNotices, type GoalImageFileInfo, type GoalImageNotice, type GoalImagesState } from "./form";
import { Note } from "./controls";
import { teamText } from "./strings";

/** Two tiles fit side by side in a 375px window with the screen's 24px insets. */
const TILE_WIDTH = 136;
const THUMB_HEIGHT = 96;

/** Placeholder values every limit phrase uses, so the hint and the notices always agree. */
export const GOAL_IMAGE_LIMITS = {
  max: String(TEAM_GOAL_IMAGE_MAX_COUNT),
  size: goalImageSize(TEAM_GOAL_IMAGE_MAX_BYTES),
  total: goalImageSize(TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES),
};

interface DomFile extends GoalImageFileInfo { readonly __file?: never }
interface DomTransfer { readonly files?: ArrayLike<DomFile>; readonly types?: ArrayLike<string> }
interface DomEvent { readonly clipboardData?: DomTransfer | null; readonly dataTransfer?: DomTransfer | null; readonly relatedTarget?: unknown; preventDefault(): void; stopPropagation(): void }
interface DomNode { addEventListener(type: string, listener: (event: DomEvent) => void): void; removeEventListener(type: string, listener: (event: DomEvent) => void): void; contains(node: unknown): boolean }
interface DomInput {
  type: string; accept: string; multiple: boolean; value: string; tabIndex: number; files: ArrayLike<DomFile> | null; onchange: (() => void) | null;
  style?: Record<string, string>; setAttribute?(name: string, value: string): void; remove?(): void; click(): void;
}
interface DomBlob { readonly size: number; readonly type: string }
interface DomReader { result: unknown; onload: (() => void) | null; onerror: (() => void) | null; readAsDataURL(file: DomFile | DomBlob): void }
interface DomBitmap { readonly width: number; readonly height: number; close?(): void }
interface DomContext2d { fillStyle: string; fillRect(x: number, y: number, width: number, height: number): void; drawImage(image: DomBitmap, x: number, y: number, width: number, height: number): void }
interface DomCanvas { width: number; height: number; getContext(type: "2d"): DomContext2d | null; toBlob(done: (blob: DomBlob | null) => void, type: string, quality: number): void }
interface DomDocument { createElement(tag: "input"): DomInput; createElement(tag: "canvas"): DomCanvas; body?: { appendChild(node: DomInput): unknown } }
interface DomGlobals { document?: DomDocument; FileReader?: new () => DomReader; createImageBitmap?: (file: DomFile) => Promise<DomBitmap> }

const dom = (): DomGlobals | null => {
  if (Platform.OS !== "web") return null;
  const globals = globalThis as unknown as DomGlobals;
  return globals.document && globals.FileReader ? globals : null;
};

/** True where images can be picked, pasted or dropped. */
export function canAttachGoalImages(): boolean {
  return dom() !== null;
}

function readBase64(globals: DomGlobals, blob: DomFile | DomBlob): Promise<string> {
  return new Promise(resolve => {
    try {
      const reader = new globals.FileReader!();
      reader.onload = () => resolve(typeof reader.result === "string" ? base64FromDataUrl(reader.result) ?? "" : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    } catch {
      resolve("");
    }
  });
}

const canShrink = (globals: DomGlobals) => typeof globals.createImageBitmap === "function";

function encode(canvas: DomCanvas, type: string, quality: number): Promise<DomBlob | null> {
  return new Promise(resolve => {
    try { canvas.toBlob(resolve, type, quality); } catch { resolve(null); }
  });
}

/** Scales a large image down in the page (WebP, or JPEG where the browser cannot write WebP) until
 * it fits the per-image cap. An image that cannot be decoded or still does not fit comes back as
 * read, so addGoalImages reports it as before. An animated GIF keeps only its first frame. */
async function shrinkImage(globals: DomGlobals, file: DomFile): Promise<TeamGoalImage & { resizedFrom?: string }> {
  let bitmap: DomBitmap | null = null;
  try {
    bitmap = await globals.createImageBitmap!(file);
    for (const step of GOAL_IMAGE_SHRINK_STEPS) {
      const { width, height } = goalImageShrinkSize(bitmap.width, bitmap.height, step.edge);
      const canvas = globals.document!.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) break;
      context.drawImage(bitmap, 0, 0, width, height);
      let blob = await encode(canvas, "image/webp", step.quality);
      if (blob?.type !== "image/webp") {
        // JPEG has no transparency: paint the page's light background under the image first.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0, width, height);
        blob = await encode(canvas, "image/jpeg", step.quality);
      }
      if (!blob || !isTeamGoalImageMimeType(blob.type) || blob.size > TEAM_GOAL_IMAGE_MAX_BYTES) continue;
      const data = await readBase64(globals, blob);
      if (data) return { name: shrunkGoalImageName(file.name, blob.type), mimeType: blob.type, data, resizedFrom: file.name };
    }
  } catch {
    // Not decodable here: fall through to the original, which is checked as usual.
  } finally {
    bitmap?.close?.();
  }
  return readImage(globals, file);
}

function readImage(globals: DomGlobals, file: DomFile): Promise<TeamGoalImage> {
  // An unreadable file comes back with no data, which addGoalImages reports as "invalid-data".
  return readBase64(globals, file).then(data => ({ name: file.name, mimeType: file.type as TeamGoalImageMimeType, data }));
}

const hasFiles = (transfer: DomTransfer | null | undefined) => Array.from(transfer?.types ?? []).includes("Files");

export function GoalImagePicker({ p, state, onUpdate, disabled, children }: {
  p: Palette;
  state: GoalImagesState;
  /** Applied to the latest state: reads finish after later picks or removals. */
  onUpdate(update: (current: GoalImagesState) => GoalImagesState): void;
  disabled: boolean;
  /** The goal field: pasting or dropping an image on it attaches the image. */
  children: ReactNode;
}) {
  const { t } = useTranslation(teamText);
  const globals = dom();
  const area = useRef<View>(null);
  const latest = useRef(state);
  latest.current = state;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);

  const ingest = (files: readonly DomFile[]) => {
    if (!globals || disabledRef.current || !files.length) return;
    const plan = planGoalImageFiles(latest.current, files, { canShrink: canShrink(globals) });
    if (!plan.accept.length) { onUpdate(current => withGoalImageNotices(current, plan.notices)); return; }
    void Promise.all(plan.accept.map(file => plan.shrink.includes(file) ? shrinkImage(globals, file) : readImage(globals, file)))
      .then(read => onUpdate(current => addGoalImages(current, read, plan.notices)));
  };
  const ingestRef = useRef(ingest);
  ingestRef.current = ingest;

  useEffect(() => {
    const node = area.current as unknown as DomNode | null;
    if (!globals || !node?.addEventListener) return;
    const onPaste = (event: DomEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
      if (!files.length) return; // Text pastes into the goal as usual.
      event.preventDefault();
      ingestRef.current(files);
    };
    const onDragOver = (event: DomEvent) => {
      if (!hasFiles(event.dataTransfer) || disabledRef.current) return;
      event.preventDefault(); // Allows the drop.
      setDragging(true);
    };
    const onDragLeave = (event: DomEvent) => {
      if (!node.contains(event.relatedTarget)) setDragging(false);
    };
    const onDrop = (event: DomEvent) => {
      setDragging(false);
      if (!hasFiles(event.dataTransfer)) return;
      // Kept from the page and from Paseo's own drop targets (opening the file, pane drops).
      event.preventDefault();
      event.stopPropagation();
      ingestRef.current(Array.from(event.dataTransfer?.files ?? []));
    };
    node.addEventListener("paste", onPaste);
    node.addEventListener("dragover", onDragOver);
    node.addEventListener("dragleave", onDragLeave);
    node.addEventListener("drop", onDrop);
    return () => {
      node.removeEventListener("paste", onPaste);
      node.removeEventListener("dragover", onDragOver);
      node.removeEventListener("dragleave", onDragLeave);
      node.removeEventListener("drop", onDrop);
    };
  }, [globals]);

  // One hidden file input per attach area, kept in the page for the area's life. An input made
  // fresh and left outside the document sometimes opened no chooser in Chrome (about one Enter in
  // five), and could be collected while the chooser was open, losing its change event.
  const input = useRef<DomInput | null>(null);
  useEffect(() => () => { input.current?.remove?.(); input.current = null; }, []);
  const fileInput = (doc: NonNullable<DomGlobals["document"]>): DomInput => {
    if (input.current) return input.current;
    const created = doc.createElement("input");
    created.type = "file";
    created.accept = TEAM_GOAL_IMAGE_MIME_TYPES.join(",");
    created.multiple = true;
    created.tabIndex = -1;
    created.setAttribute?.("aria-hidden", "true");
    created.setAttribute?.("data-testid", "team-goal-images-input");
    if (created.style) Object.assign(created.style, { position: "fixed", top: "0", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
    created.onchange = () => {
      const files = Array.from(created.files ?? []);
      // Cleared so choosing the same file again (after removing it) still reports a change.
      created.value = "";
      ingestRef.current(files);
    };
    doc.body?.appendChild(created);
    input.current = created;
    return created;
  };
  // Called from the button's click, which Enter and Space on the focused <button> also produce
  // (on keydown), so it runs inside the user activation the chooser needs.
  const pick = () => {
    if (!globals?.document || disabled) return;
    fileInput(globals.document).click();
  };

  const full = state.images.length >= TEAM_GOAL_IMAGE_MAX_COUNT;
  return <View ref={area} testID="team-goal-images" style={{ gap: SPACE.sm, minWidth: 0, borderRadius: RADIUS.lg,
    ...(dragging ? { borderWidth: 1, borderStyle: "dashed", borderColor: p.running, backgroundColor: p.hover } : {}) }}>
    {children}
    {globals && <View style={{ gap: SPACE.sm, minWidth: 0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
        <Pressable testID="team-goal-images-attach" accessibilityRole="button" accessibilityLabel={t("goalImageAttach")}
          accessibilityState={{ disabled: disabled || full }} disabled={disabled || full} onPress={pick}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET, paddingHorizontal: SPACE.lg,
            borderRadius: RADIUS.md, borderWidth: 1, borderColor: focused ? p.running : p.guide, backgroundColor: pressed ? p.pressed : "transparent",
            opacity: disabled || full ? DISABLED_OPACITY : 1 })}>
          <Icon name="ImagePlus" size={16} color={p.foreground} />
          <Text style={{ color: p.foreground, ...TYPE.control }}>{t("goalImageAttach")}</Text>
        </Pressable>
        {state.images.length > 0 && <Text style={{ color: p.muted, ...TYPE.meta }}>
          {t("goalImageCount", { n: String(state.images.length), max: GOAL_IMAGE_LIMITS.max })}</Text>}
      </View>
      <Note p={p}>{t(dragging ? "goalImageDrop" : "goalImageHint", GOAL_IMAGE_LIMITS)}</Note>
      {state.images.length > 0 && <View testID="team-goal-images-list" style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, minWidth: 0 }}>
        {state.images.map(image => <GoalImageTile key={image.id} p={p} name={image.name} bytes={image.bytes} uri={goalImageUri(image)}
          removeLabel={t("goalImageRemove", { name: image.name })} disabled={disabled}
          onRemove={() => onUpdate(current => removeGoalImage(current, image.id))} />)}
      </View>}
      {state.notices.map((notice, index) => <Note key={`${index}:${notice.problem}:${notice.name ?? ""}`} p={p} error={notice.problem !== "resized"}>{t(goalImageNoticeKey(notice.problem), goalImageNoticeParams(notice))}</Note>)}
    </View>}
  </View>;
}

/** Every notice phrase takes the limits and the file's name. */
export function goalImageNoticeParams(notice: GoalImageNotice): typeof GOAL_IMAGE_LIMITS & { name: string } {
  return { ...GOAL_IMAGE_LIMITS, name: notice.name ?? "" };
}

function GoalImageTile({ p, name, bytes, uri, removeLabel, disabled, onRemove }: {
  p: Palette; name: string; bytes: number; uri: string | null; removeLabel?: string; disabled?: boolean; onRemove?: () => void;
}) {
  const [focused, setFocused] = useState(false);
  return <View style={{ width: TILE_WIDTH, maxWidth: "100%", minWidth: 0, borderWidth: 1, borderColor: p.guide, borderRadius: RADIUS.md, overflow: "hidden", backgroundColor: p.background }}>
    {uri ? <Image source={{ uri }} accessibilityLabel={name} resizeMode="contain" style={{ width: "100%", height: THUMB_HEIGHT, backgroundColor: p.hover }} />
      : <View style={{ height: THUMB_HEIGHT, alignItems: "center", justifyContent: "center", backgroundColor: p.hover }}>
        <Icon name="Image" size={24} color={p.muted} />
      </View>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingStart: SPACE.sm, minHeight: onRemove ? TOUCH_TARGET : 36, minWidth: 0 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.meta }}>{name}</Text>
        <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.caption }}>{goalImageSize(bytes)}</Text>
      </View>
      {onRemove && <Pressable accessibilityRole="button" accessibilityLabel={removeLabel} accessibilityState={{ disabled: !!disabled }} disabled={disabled}
        onPress={onRemove} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={({ pressed }) => ({ width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md,
          borderWidth: 1, borderColor: focused ? p.running : "transparent", backgroundColor: pressed ? p.pressed : "transparent", opacity: disabled ? DISABLED_OPACITY : 1 })}>
        <Icon name="X" size={16} color={p.muted} />
      </Pressable>}
    </View>
  </View>;
}

/** The images saved with the team (review, refinement, a running team): names and sizes from the
 * record, with the picture when this screen still holds it. */
export function SavedGoalImages({ p, items }: { p: Palette; items: readonly { key: string; name: string; bytes: number; uri: string | null }[] }) {
  const { t } = useTranslation(teamText);
  if (!items.length) return null;
  return <View testID="team-goal-images-saved" style={{ gap: SPACE.sm, minWidth: 0 }}>
    <Text style={{ color: p.foreground, ...TYPE.control }}>{t("goalImagesSaved", { n: String(items.length) })}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, minWidth: 0 }}>
      {items.map(item => <GoalImageTile key={item.key} p={p} name={item.name} bytes={item.bytes} uri={item.uri} />)}
    </View>
    <Note p={p}>{t("goalImagesSavedHint")}</Note>
  </View>;
}
