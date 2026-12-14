import assert from "node:assert/strict";
import { test } from "node:test";
import * as attachments from "../shared/team/attachments.ts";
import { TEAM_GOAL_IMAGE_MAX_BYTES, TEAM_GOAL_IMAGE_MAX_COUNT, TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES, type TeamGoalImage } from "../shared/team/attachments.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition } from "../shared/team/model.ts";
import { createTeam } from "../shared/team/rpc.ts";
import * as form from "../client/team/form.ts";
import { teamText } from "../client/team/strings.ts";
import { createReact, findAll, loadClient, typeName, type El } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";

/** Strict base64 of exactly `bytes` decoded bytes (a multiple of 3). */
const base64Of = (bytes: number) => "AAAA".repeat(bytes / 3);
const png = (name: string, bytes = 3): TeamGoalImage => ({ name, mimeType: "image/png", data: base64Of(bytes) });
const MB = 1024 * 1024;

test("goal images are added, removed one by one and cleared", () => {
  let state = form.blankGoalImages();
  assert.deepEqual(state, { images: [], notices: [] });
  state = form.addGoalImages(state, [png("a.png"), png("b.png", 6)]);
  assert.deepEqual(state.images.map(image => [image.name, image.bytes]), [["a.png", 3], ["b.png", 6]]);
  assert.deepEqual(state.notices, []);
  assert.notEqual(state.images[0].id, state.images[1].id);
  state = form.removeGoalImage(state, state.images[0].id);
  assert.deepEqual(state.images.map(image => image.name), ["b.png"]);
  assert.deepEqual(form.blankGoalImages().images, []);
});

test("the count limit keeps the first images and says why the rest were left out", () => {
  const six = Array.from({ length: TEAM_GOAL_IMAGE_MAX_COUNT + 1 }, (_, index) => png(`${index}.png`));
  const state = form.addGoalImages(form.blankGoalImages(), six);
  assert.equal(state.images.length, TEAM_GOAL_IMAGE_MAX_COUNT);
  assert.deepEqual(state.notices, [{ problem: "too-many" }]);
  // Planning before reading stops at the room left too, so a full list reads nothing.
  const plan = form.planGoalImageFiles(state, [{ name: "late.png", type: "image/png", size: 10 }]);
  assert.deepEqual(plan, { accept: [], shrink: [], notices: [{ problem: "too-many" }] });
});

test("where the page can scale images, oversized and over-total files are read as scaled-down copies", () => {
  const files = [
    { name: "retina.png", type: "image/png", size: 9 * MB },
    { name: "gigantic.png", type: "image/png", size: form.GOAL_IMAGE_SHRINK_SOURCE_MAX_BYTES + 1 },
    { name: "doc.pdf", type: "application/pdf", size: 10 },
    { name: "small.png", type: "image/png", size: 10 },
  ];
  const plan = form.planGoalImageFiles(form.blankGoalImages(), files, { canShrink: true });
  assert.deepEqual(plan.accept.map(file => file.name), ["retina.png", "small.png"]);
  assert.deepEqual(plan.shrink.map(file => file.name), ["retina.png"]);
  assert.deepEqual(plan.notices, [{ problem: "too-large", name: "gigantic.png" }, { problem: "unsupported-type", name: "doc.pdf" }]);
  // Without scaling (native apps, no createImageBitmap) the same files are refused as before.
  assert.deepEqual(form.planGoalImageFiles(form.blankGoalImages(), files).shrink, []);
  // Four 4.5 MB files pass the 16 MB total: the fourth is scaled down instead of being refused.
  const four = ["1", "2", "3", "4"].map(name => ({ name: `${name}.png`, type: "image/png", size: 4.5 * MB }));
  const total = form.planGoalImageFiles(form.blankGoalImages(), four, { canShrink: true });
  assert.deepEqual(total.accept.map(file => file.name), ["1.png", "2.png", "3.png", "4.png"]);
  assert.deepEqual(total.shrink.map(file => file.name), ["4.png"]);
  assert.deepEqual(total.notices, []);
  // The count limit still applies to scaled-down files.
  const six = ["1", "2", "3", "4", "5", "6"].map(name => ({ name: `${name}.png`, type: "image/png", size: 9 * MB }));
  const many = form.planGoalImageFiles(form.blankGoalImages(), six, { canShrink: true });
  assert.equal(many.accept.length, TEAM_GOAL_IMAGE_MAX_COUNT);
  assert.deepEqual(many.notices, [{ problem: "too-many" }]);
});

test("scaled-down copies keep the aspect ratio, never grow, and take the new format's extension", () => {
  assert.deepEqual(form.goalImageShrinkSize(5120, 2880, 2048), { width: 2048, height: 1152 });
  assert.deepEqual(form.goalImageShrinkSize(1170, 2532, 1600), { width: 739, height: 1600 });
  assert.deepEqual(form.goalImageShrinkSize(800, 600, 2048), { width: 800, height: 600 });
  assert.deepEqual(form.GOAL_IMAGE_SHRINK_STEPS.map(step => step.edge), [2048, 1600, 1280]);
  assert.equal(form.shrunkGoalImageName("Screen Shot 2026-12-14.png", "image/webp"), "Screen Shot 2026-12-14.webp");
  assert.equal(form.shrunkGoalImageName("mockup", "image/jpeg"), "mockup.jpg");
  assert.equal(form.shrunkGoalImageName("  ", "image/webp"), "image.webp");
});

test("a scaled-down image is added with an informational notice; one that still does not fit is refused", () => {
  const state = form.addGoalImages(form.blankGoalImages(), [
    { name: "retina.webp", mimeType: "image/webp", data: base64Of(3 * 400_000), resizedFrom: "retina.png" },
    { name: "still-big.png", mimeType: "image/png", data: base64Of(TEAM_GOAL_IMAGE_MAX_BYTES + 3) },
  ]);
  assert.deepEqual(state.images.map(image => image.name), ["retina.webp"]);
  assert.deepEqual(state.notices, [{ problem: "resized", name: "retina.png" }, { problem: "too-large", name: "still-big.png" }]);
  assert.equal(form.goalImageNoticeKey("resized"), "goalImageResized");
  assert.equal(attachments.checkTeamGoalImages(form.goalImagesForRpc(state)!), null);
});

test("type, per-image size, total size and unreadable data are refused with the file's name", () => {
  const plan = form.planGoalImageFiles(form.blankGoalImages(), [
    { name: "doc.pdf", type: "application/pdf", size: 10 },
    { name: "huge.png", type: "image/png", size: TEAM_GOAL_IMAGE_MAX_BYTES + 1 },
    { name: "empty.gif", type: "image/gif", size: 0 },
    { name: "ok.webp", type: "image/webp", size: 10 },
  ]);
  assert.deepEqual(plan.accept.map(file => file.name), ["ok.webp"]);
  assert.deepEqual(plan.notices, [
    { problem: "unsupported-type", name: "doc.pdf" }, { problem: "too-large", name: "huge.png" }, { problem: "invalid-data", name: "empty.gif" },
  ]);
  const read = form.addGoalImages(form.blankGoalImages(), [
    { name: "bad.png", mimeType: "image/png", data: "" },
    { name: "fake.bmp", mimeType: "image/bmp" as "image/png", data: base64Of(3) },
    { name: "big.jpg", mimeType: "image/jpeg", data: base64Of(TEAM_GOAL_IMAGE_MAX_BYTES + 3) },
    png("fine.png"),
  ], plan.notices);
  assert.deepEqual(read.images.map(image => image.name), ["fine.png"]);
  assert.deepEqual(read.notices.map(notice => notice.problem), ["unsupported-type", "too-large", "invalid-data", "invalid-data", "unsupported-type", "too-large"]);
});

test("images whose sizes add up past the total cap are left out, before and after reading", () => {
  const each = 4.5 * MB; // Under the per-image cap; four of them exceed the total.
  assert.ok(each <= TEAM_GOAL_IMAGE_MAX_BYTES && each * 4 > TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES);
  const files = ["1", "2", "3", "4"].map(name => ({ name: `${name}.png`, type: "image/png", size: each }));
  const plan = form.planGoalImageFiles(form.blankGoalImages(), files);
  assert.deepEqual(plan.accept.map(file => file.name), ["1.png", "2.png", "3.png"]);
  assert.deepEqual(plan.notices, [{ problem: "total-too-large", name: "4.png" }]);
  // Reads that finish after an earlier batch are checked against the latest list again.
  const three = form.addGoalImages(form.blankGoalImages(), ["1", "2", "3"].map(name => png(`${name}.png`, each)));
  const late = form.addGoalImages(three, [png("4.png", each), png("small.png")]);
  assert.deepEqual(late.images.map(image => image.name), ["1.png", "2.png", "3.png", "small.png"]);
  assert.deepEqual(late.notices, [{ problem: "total-too-large", name: "4.png" }]);
  assert.ok(form.goalImagesTotalBytes(late.images) <= TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES);
  assert.equal(attachments.checkTeamGoalImages(form.goalImagesForRpc(late)!), null);
});

test("names, data URLs and sizes are normalized for display and the wire", () => {
  assert.equal(form.goalImageName("  shot.png ", "image/png", 0), "shot.png");
  assert.equal(form.goalImageName("", "image/jpeg", 2), "image-3.jpg");
  assert.equal(form.goalImageName("x".repeat(300), "image/png", 0).length, attachments.TEAM_GOAL_IMAGE_NAME_MAX);
  assert.equal(form.base64FromDataUrl("data:image/png;base64,iVBORw0KGgo="), "iVBORw0KGgo=");
  assert.equal(form.base64FromDataUrl("data:text/plain,hello"), null);
  assert.equal(form.goalImageSize(5 * MB), "5\u00a0MB");
  assert.equal(form.goalImageSize(16 * MB), "16\u00a0MB");
  assert.equal(form.goalImageSize(1500), "1\u00a0KB");
  assert.equal(form.goalImageUri({ mimeType: "image/gif", data: "R0lG" }), "data:image/gif;base64,R0lG");
});

const composition: TeamComposition = {
  name: "Team", goal: "Match the mockup", plannerAi: { providerId: "p", modelId: null, thinkingOptionId: null, modeId: null },
  leaderAi: { providerId: "p", modelId: null, thinkingOptionId: null, modeId: null }, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [],
};

test("team.create carries the images as name, MIME type and plain base64", () => {
  const state = form.addGoalImages(form.blankGoalImages(), [png("mockup.png")]);
  assert.equal(form.goalImagesForRpc(form.blankGoalImages()), undefined);
  assert.equal(form.goalImagesSendable(form.blankGoalImages()), true);
  const images = form.goalImagesForRpc(state)!;
  assert.deepEqual(images, [{ name: "mockup.png", mimeType: "image/png", data: "AAAA" }]);
  const input = { hostId: "host", projectId: "project", id: "team", composition, images };
  assert.equal(createTeam.input.safeParse(input).success, true);
  assert.equal(createTeam.input.safeParse({ ...input, images: [{ ...images[0], id: "local" }] }).success, false, "local fields stay out of the request");
});

test("review shows the saved references, with the picture while this screen still holds it", () => {
  const local = form.addGoalImages(form.blankGoalImages(), [png("a.png"), png("b.png")]).images;
  const record = { ...createTeamDraft({ id: "t", hostId: "h", projectId: "p", workspaceId: null, composition, createdAt: "2026-12-14T00:00:00.000Z" }),
    goalImages: [{ name: "a.png", mimeType: "image/png" as const, path: "/host/a.png", bytes: 3 }, { name: "other.png", mimeType: "image/png" as const, path: "/host/o.png", bytes: 9 }] };
  const shown = form.savedGoalImages(record, local);
  assert.deepEqual(shown.map(item => [item.name, item.bytes, item.uri !== null]), [["a.png", 3, true], ["other.png", 9, false]]);
  assert.deepEqual(form.savedGoalImages(null, local), []);
  assert.deepEqual(form.savedGoalImages({ goalImages: undefined }, local), []);
});

test("every attachment phrase exists in all nine languages with the same placeholders", () => {
  const keys = [...Object.values(form.GOAL_IMAGE_NOTICE_KEYS), "goalImageAttach", "goalImageHint", "goalImageDrop", "goalImageCount", "goalImageRemove", "goalImagesSaved", "goalImagesSavedHint", "invalidAttachment"];
  assert.equal(form.goalImageNoticeKey("total-too-large"), "goalImageTotalTooLarge");
  const resources = teamText.resources as unknown as Record<string, Record<string, string>>;
  for (const lang of ["en", "ko", "ja", "zh-CN", "es", "fr", "pt-BR", "ru", "ar"]) {
    for (const key of keys) {
      const text = resources[lang]?.[key];
      assert.ok(text?.trim(), `${lang}.${key}`);
      const names = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort().join(",");
      assert.equal(names(text), names(resources.en[key]), `${lang}.${key} placeholders`);
    }
  }
  assert.match(resources.en.goalImageTotalTooLarge, /\{\{total\}\}/);
  assert.match(resources.ko.goalImageHint, /\{\{max\}\}.*\{\{size\}\}.*\{\{total\}\}/);
});

// The component, with the page's DOM stubbed.
const p = { background: "#111", hover: "#222", guide: "#333", foreground: "#fff", muted: "#aaa", running: "#0af", pressed: "#444", danger: "#f00" } as Palette;
function picker(os = "web") {
  const { react, mount } = createReact();
  const inputs: { type: string; accept: string; multiple: boolean; value: string; tabIndex: number; clicked: number; files: unknown; onchange: (() => void) | null }[] = [];
  const appended: unknown[] = [];
  const reactNative = new Proxy({ Platform: { OS: os } } as Record<string, unknown>, {
    get: (target, key) => key in target ? target[key as string] : key === "__esModule" ? true : typeof key === "string" ? key : undefined,
  });
  class FileReader { result: unknown = null; onload: (() => void) | null = null; onerror: (() => void) | null = null;
    readAsDataURL(file: { type: string; body: string }) { this.result = `data:${file.type};base64,${file.body}`; queueMicrotask(() => this.onload?.()); } }
  const mod = loadClient<typeof import("../client/team/goal-images.tsx")>("client/team/goal-images.tsx", [], {
    react,
    modules: {
      "react-native": reactNative,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => params ? `${key}:${JSON.stringify(params)}` : key }) },
      "../../shared/team/attachments": attachments, "./form": form,
    },
    globals: {
      FileReader, queueMicrotask,
      document: {
        createElement: () => { const input = { type: "", accept: "", multiple: false, value: "", tabIndex: 0, clicked: 0, files: null, onchange: null, click() { input.clicked++; } }; inputs.push(input); return input; },
        body: { appendChild: (node: unknown) => appended.push(node) },
      },
    },
  });
  let state = form.blankGoalImages();
  type Props = Parameters<typeof mod.GoalImagePicker>[0];
  let props: Props = { p, state, disabled: false, children: "goal-field", onUpdate(update) { state = update(state); props = { ...props, state }; view.update(props); } };
  const view = mount(mod.GoalImagePicker, props);
  return { view, inputs, appended, state: () => state };
}

test("the attach button is a labelled button that opens a file picker for the four image types", async () => {
  const { view, inputs, appended, state } = picker();
  const tree = view.tree();
  const attach = findAll(tree, el => el.props.testID === "team-goal-images-attach")[0];
  assert.equal(attach.props.accessibilityRole, "button");
  assert.equal(attach.props.accessibilityLabel, "goalImageAttach");
  attach.props.onPress();
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].type, "file");
  assert.equal(inputs[0].accept, "image/png,image/jpeg,image/webp,image/gif");
  assert.equal(inputs[0].multiple, true);
  assert.equal(inputs[0].clicked, 1);
  // The input lives in the page (a detached one sometimes opened no chooser) and is out of the tab order.
  assert.deepEqual(appended, [inputs[0]]);
  assert.equal(inputs[0].tabIndex, -1);
  inputs[0].files = [{ name: "mock.png", type: "image/png", size: 3, body: "AAAA" }, { name: "notes.txt", type: "text/plain", size: 3, body: "" }];
  inputs[0].value = "C:\\fakepath\\mock.png";
  inputs[0].onchange!();
  assert.equal(inputs[0].value, "", "cleared so the same file can be chosen again");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(state().images.map(image => image.name), ["mock.png"]);
  assert.deepEqual(state().notices, [{ problem: "unsupported-type", name: "notes.txt" }]);
  const updated = view.tree();
  const tiles = findAll(updated, el => typeName(el) === "GoalImageTile");
  assert.equal(tiles.length, 1);
  assert.match(tiles[0].props.removeLabel, /^goalImageRemove:.*mock\.png/);
  assert.equal(tiles[0].props.uri, "data:image/png;base64,AAAA");
  const list = findAll(updated, el => el.props.testID === "team-goal-images-list")[0];
  assert.equal(list.props.style.flexWrap, "wrap", "thumbnails wrap at narrow widths");
  tiles[0].props.onRemove();
  assert.deepEqual(state().images, []);
  // Picking again reuses the same input rather than adding another to the page.
  findAll(view.tree(), el => el.props.testID === "team-goal-images-attach")[0].props.onPress();
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].clicked, 2);
  assert.equal(appended.length, 1);
});

test("the hint states the limits from the shared constants", () => {
  const { view } = picker();
  const hint = findAll(view.tree(), (el: El) => typeName(el) === "Note")[0];
  assert.equal(hint.props.children, `goalImageHint:${JSON.stringify({ max: "5", size: "5\u00a0MB", total: form.goalImageSize(TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES) })}`);
});

test("native apps without a page DOM show the goal field only", () => {
  const { view } = picker("ios");
  assert.equal(findAll(view.tree(), el => el.props.testID === "team-goal-images-attach").length, 0);
  assert.match(JSON.stringify(view.tree()), /goal-field/);
});

test("thumbnails show the whole picture: screenshots and mockups are not cropped", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ GoalImageTile: (props: Record<string, unknown>) => unknown }>("client/team/goal-images.tsx", ["GoalImageTile"], {
    react, modules: { "../../shared/team/attachments": attachments, "./form": form },
  });
  for (const onRemove of [() => {}, undefined]) {
    const tree = mount(mod.GoalImageTile, { p, name: "wide.png", bytes: 3, uri: "data:image/png;base64,AAAA", onRemove, removeLabel: "remove" }).tree();
    const image = findAll(tree, el => typeName(el) === "Image")[0];
    assert.equal(image.props.resizeMode, "contain");
    assert.equal(image.props.style.backgroundColor, p.hover);
  }
});
