import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanProjectGroups, editProjectGroup, findProjectGroup, groupProjectBlocks, moveProjectToGroup, toggleProjectGroupMembership, projectGroupDropAt, projectGroupKey, setProjectGroups, type ProjectGroup } from "../shared/project-groups.ts";
import { getProjectOrder, projectOrderKey, setProjectOrder } from "../shared/project-order.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";
import { reorderGroupMembers, reorderProjectUnits } from "../client/sidebar-visibility.ts";

const group: ProjectGroup = { id: "g", name: "Analytics", hostId: "h1", color: 3, members: ["/one", "/two"] };
const other: ProjectGroup = { id: "other", name: "Other", hostId: "h2", members: ["/two"] };

test("groups are host-scoped, moving folders removes their previous membership, renaming keeps the id", () => {
  const renamed = { ...group, name: "Learning" };
  const created = editProjectGroup([], group);
  assert.deepEqual(editProjectGroup(created, renamed), [renamed]);
  const next = editProjectGroup([renamed, other], { id: "new", name: "New", hostId: "h1", members: ["/two", "/three"] });
  assert.deepEqual(next[0].members, ["/one"]);
  assert.equal(findProjectGroup(next, "h1", "/two")?.id, "new");
  assert.equal(findProjectGroup(next, "h2", "/two")?.id, "other");
  assert.deepEqual(cleanProjectGroups([{ ...group, members: ["/one", "/one"] }, { ...group, id: "duplicate" }, { ...other, members: [] }, null]), [
    { ...group, members: ["/one"] }, { ...group, id: "duplicate", members: ["/two"] }, { ...other, members: [] },
  ]);
});

test("group headers contain their folders in saved order and ungrouped folders stay separate", () => {
  const blocks = ["/two", "/outside", "/one"].map((root) => ({ projectKey: root, roots: [root] }));
  const units = groupProjectBlocks(blocks, (root) => findProjectGroup([group], "h1", root));
  assert.deepEqual(units.map((unit) => [unit.key, unit.blocks.map((block) => block.projectKey)]), [
    [projectGroupKey(group.id), ["/two", "/one"]], ["/outside", ["/outside"]],
  ]);
  assert.deepEqual(groupProjectBlocks(blocks, () => undefined).map((unit) => unit.key), blocks.map((block) => block.projectKey));
});

test("group and member ordering preserves hidden, offline and other-host project slots", () => {
  const key = (root: string) => projectOrderKey("h1", root);
  const a = key("/one"), b = key("/two"), c = key("/outside"), hidden = key("/hidden"), remote = projectOrderKey("h2", "/two");
  const before = [a, hidden, c, remote, b];
  assert.deepEqual(reorderGroupMembers(before, [b, a]), [b, hidden, c, remote, a]);
  assert.deepEqual(reorderProjectUnits(before, [c, a, b], "h1"), [c, hidden, a, remote, b]);
});

test("group settings survive server reload, other preference writes and host-scoped project deletion", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-project-groups-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const first = await import(`../server/project-order.ts?scenario=${"project-groups-first"}`);
    const handlers = new Map();
    first.registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectGroups, []);
    await handlers.get(setProjectGroups)({ groups: [group, other] });
    await handlers.get(setProjectOrder)({ order: [projectOrderKey("h1", "/one")] });
    const raw = JSON.parse(await readFile(join(home, "atrium", "project-order.json"), "utf8"));
    assert.deepEqual(raw.projectGroups, [group, other]);
    const restarted = await import(`../server/project-order.ts?scenario=${"project-groups-restarted"}`);
    restarted.registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectGroups, [group, other]);
    await restarted.pruneDeletedProject("h1", "p", "/two");
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectGroups, [{ ...group, members: ["/one"] }, other]);
    await handlers.get(setProjectGroups)({ groups: [{ ...group, members: [] }, other] });
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectGroups, [{ ...group, members: [] }, other]);
    const persisted = JSON.parse(await readFile(join(home, "atrium", "project-order.json"), "utf8"));
    assert.deepEqual(persisted.projectGroups, [{ ...group, members: [] }, other]);
    await handlers.get(setProjectGroups)({ groups: [other] });
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectGroups, [other]);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});


test("dropping a folder on another group's header moves its membership and retains colors", () => {
  const destination: ProjectGroup = { id: "destination", name: "Destination", hostId: "h1", color: 6, members: ["/three"] };
  const groups = [group, destination, other];
  assert.deepEqual(moveProjectToGroup(groups, destination.id, "h1", "/two"), [
    { ...group, members: ["/one"] }, { ...destination, members: ["/three", "/two"] }, other,
  ]);
  assert.equal(moveProjectToGroup(groups, other.id, "h1", "/one"), null);
  assert.equal(moveProjectToGroup(groups, group.id, "h1", "/one"), null);
  assert.equal(moveProjectToGroup(groups, "missing", "h1", "/one"), null);
  assert.equal(cleanProjectGroups([other])[0].color, undefined);
});

test("group drop uses the central part of the header and leaves edges and outside free for reordering", () => {
  const zones = [{ id: "group", x: 10, y: 100, width: 240, height: 40 }];
  assert.equal(projectGroupDropAt(zones, 100, 120), "group");
  assert.equal(projectGroupDropAt(zones, 100, 104), undefined);
  assert.equal(projectGroupDropAt(zones, 100, 137), undefined);
  assert.equal(projectGroupDropAt(zones, 255, 120), undefined);
  assert.equal(projectGroupDropAt(zones, 100, 200), undefined);
});


test("project group edit applies each checkbox and color immediately and closing does not undo them", () => {
  const { react, mount } = createReact();
  const { ProjectGroupDialog } = loadClient("client/project-groups.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: { Content: "ModalContent" }, TextInput: "TextInput" },
      "../shared/project-groups": { editProjectGroup, toggleProjectGroupMembership },
      "./look": { projectColorIndex: () => 0, projectColor: () => "#111111" },
    },
  });
  let groups = [group, other];
  let closed = 0;
  const props = () => ({
    pick: { hostId: group.hostId, group }, groups,
    folders: ["/one", "/two", "/three"],
    onClose: () => closed++,
    onChange: (change: (current: readonly ProjectGroup[]) => readonly ProjectGroup[] | null) => {
      const next = change(groups);
      if (next) groups = cleanProjectGroups(next);
      view.update(props());
    },
    p: { projects: Array.from({ length: 8 }, () => "#111111") },
  });
  const view = mount(ProjectGroupDialog, props());
  assert.equal(view.tree().props.icon.props.name, "Layers");
  const checkbox = (path: string) => findAll(view.tree(), (el) => typeName(el) === "GroupChoice" && el.props.detail === path)[0];
  assert.equal(checkbox("/three").props.checked, false);
  checkbox("/three").props.onPress();
  assert.equal(checkbox("/three").props.checked, true);
  assert.deepEqual(groups[0].members, ["/one", "/two", "/three"]);
  checkbox("/one").props.onPress();
  assert.deepEqual(groups[0].members, ["/two", "/three"]);
  findAll(view.tree(), (el) => el.props.accessibilityLabel === "projectGroupColor 7")[0].props.onPress();
  assert.equal(groups[0].color, 6);
  findAll(view.tree(), (el) => typeName(el) === "TextInput")[0].props.onChangeText("Renamed");
  assert.equal(groups[0].name, "Renamed");
  assert.deepEqual(findAll(view.tree(), (el) => typeName(el) === "DialogAction").map((el) => el.props.label), ["projectGroupDissolve"]);
  checkbox("/two").props.onPress();
  checkbox("/three").props.onPress();
  assert.deepEqual(groups.find((g) => g.id === group.id)?.members, []);
  assert.equal(groups.find((g) => g.id === group.id)?.name, "Renamed");
  assert.equal(groups.find((g) => g.id === group.id)?.color, 6);
  checkbox("/three").props.onPress();
  assert.deepEqual(groups.find((g) => g.id === group.id)?.members, ["/three"]);
  assert.equal(groups.find((g) => g.id === group.id)?.name, "Renamed");
  assert.equal(groups.find((g) => g.id === group.id)?.color, 6);
  view.tree().props.onOpenChange(false);
  assert.equal(closed, 1);
  assert.deepEqual(groups.find((g) => g.id === group.id)?.members, ["/three"]);
});

test("project group picker Back returns to settings, new group Back returns to the picker without undoing changes", () => {
  const { react, mount } = createReact();
  let nextId = 0;
  const { ProjectGroupDialog } = loadClient("client/project-groups.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: { Content: "ModalContent" }, TextInput: "TextInput" },
      "../shared/project-groups": { editProjectGroup, toggleProjectGroupMembership },
      "../shared/session-groups": { newGroupId: () => `fresh-${++nextId}` },
      "./look": { projectColorIndex: () => 0, projectColor: () => "#111111" },
    },
  });
  let groups = [group, other];
  let back = 0;
  let closed = 0;
  const props = () => ({
    pick: { hostId: "h1", root: "/three", projectKey: "project-three" }, groups,
    folders: ["/one", "/two", "/three"],
    onBack: () => back++,
    onClose: () => closed++,
    onChange: (change: (current: readonly ProjectGroup[]) => readonly ProjectGroup[] | null) => {
      const next = change(groups);
      if (next) groups = cleanProjectGroups(next);
      view.update(props());
    },
    p: { projects: Array.from({ length: 8 }, () => "#111111") },
  });
  const view = mount(ProjectGroupDialog, props());
  const pressBack = () => {
    const button = view.tree().props.icon;
    assert.equal(button.props.accessibilityLabel, "projectGroupBack");
    assert.equal(button.props.children.props.name, "ChevronLeft");
    assert.equal(findAll(view.tree(), (el) => el.props.accessibilityLabel === "projectGroupBack").length, 0);
    button.props.onPress();
  };
  pressBack();
  assert.equal(back, 1);
  assert.equal(closed, 0);
  const create = () => findAll(view.tree(), (el) => typeName(el) === "GroupChoice" && el.props.label === "projectGroupCreate")[0].props.onPress();
  create();
  const created = findProjectGroup(groups, "h1", "/three");
  assert.ok(created);
  pressBack();
  assert.equal(back, 1);
  assert.equal(view.tree().props.title, "projectGroupOptions");
  assert.equal(findProjectGroup(groups, "h1", "/three")?.id, created.id);
  pressBack();
  assert.equal(back, 2);
  view.tree().props.onOpenChange(false);
  assert.equal(closed, 1);
});


test("project group membership is an immediate checkbox toggle and the picker stays open", () => {
  const { react, mount } = createReact();
  const { ProjectGroupDialog } = loadClient("client/project-groups.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: { Content: "ModalContent" }, TextInput: "TextInput" },
      "../shared/project-groups": { editProjectGroup, toggleProjectGroupMembership },
      "../shared/session-groups": { newGroupId: () => "fresh" },
      "./look": { projectColorIndex: () => 0, projectColor: () => "#111111" },
    },
  });
  const single = { ...group, members: ["/one"] };
  const destination = { id: "dest", name: "Destination", hostId: "h1", members: ["/two"] };
  let groups = [single, destination, other];
  let closed = 0;
  const props = () => ({
    pick: { hostId: "h1", root: "/one", projectKey: "project-one" }, groups,
    folders: ["/one", "/two"],
    onClose: () => closed++,
    onChange: (change: (current: readonly ProjectGroup[]) => readonly ProjectGroup[] | null) => {
      const next = change(groups);
      if (next) groups = cleanProjectGroups(next);
      view.update(props());
    },
    p: { projects: Array.from({ length: 8 }, () => "#111111") },
  });
  const view = mount(ProjectGroupDialog, props());
  const choice = (name: string) => findAll(view.tree(), (el) => typeName(el) === "GroupChoice" && el.props.label === name)[0];
  assert.equal(choice(single.name).props.checked, true);
  assert.equal(choice(single.name).props.checkbox, true);
  assert.equal(choice(destination.name).props.checked, false);
  assert.equal(choice(other.name), undefined);
  choice(single.name).props.onPress();
  assert.equal(choice(single.name).props.checked, false);
  assert.deepEqual(groups.find((g) => g.id === single.id)?.members, []);
  const units = groupProjectBlocks([{ projectKey: "/one" }], (root) => findProjectGroup(groups, "h1", root), groups);
  assert.deepEqual(units.find((unit) => unit.group?.id === single.id)?.blocks, []);
  choice(single.name).props.onPress();
  assert.equal(choice(single.name).props.checked, true);
  choice(destination.name).props.onPress();
  assert.equal(choice(single.name).props.checked, false);
  assert.equal(choice(destination.name).props.checked, true);
  assert.deepEqual(groups.find((g) => g.id === other.id)?.members, other.members);
  assert.equal(closed, 0);
  assert.equal(findAll(view.tree(), (el) => el.props.label === "removeFromGroup").length, 0);
  view.tree().props.onOpenChange(false);
  assert.equal(closed, 1);
});
