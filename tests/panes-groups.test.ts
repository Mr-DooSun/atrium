import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capturePaneGroup, updatePaneGroup, renamePaneGroup, restorePaneGroup, removePaneGroup, parsePaneGroups, serializePaneGroups } from '../shared/panes/groups.ts';

const a = JSON.stringify(['h', 'a']), b = JSON.stringify(['h', 'b']);
const layout = { version: 1 as const, panes: JSON.stringify([['h','a',a], ['h','b',b]]), tiles: JSON.stringify(['row',[a,b],[0.5,0.5]]), focusedKey: a };
const resized = { ...layout, tiles: JSON.stringify(['row',[a,b],[0.7,0.3]]), focusedKey: b };

test('named split view retains identity across capture, rename, resize, restore and reload', () => {
  const created = capturePaneGroup([], '  Work  ', layout, 'view-1');
  assert.equal(created.length, 1);
  const updated = capturePaneGroup(created, 'New name', resized, 'another-id');
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, 'view-1');
  const renamed = renamePaneGroup(updated, 'view-1', '  Focus  ');
  const reloaded = parsePaneGroups(serializePaneGroups(renamed));
  assert.equal(reloaded[0].name, 'Focus');
  assert.deepEqual(restorePaneGroup(reloaded, 'view-1'), resized);
  assert.deepEqual(restorePaneGroup(updatePaneGroup(reloaded, 'view-1', layout), 'view-1'), layout);
  assert.deepEqual(removePaneGroup(reloaded, 'view-1'), []);
  assert.equal(restorePaneGroup(reloaded, 'missing'), null);
});

test('named views reject invalid layouts and ignore corrupt or duplicate saved entries', () => {
  assert.deepEqual(capturePaneGroup([], 'bad', { ...layout, tiles: 'bad' }), []);
  const groups = capturePaneGroup([], 'work', layout, 'x');
  assert.deepEqual(parsePaneGroups('{'), []);
  assert.deepEqual(parsePaneGroups(JSON.stringify({version: 2, groups})), []);
  assert.equal(parsePaneGroups(JSON.stringify({version: 1, groups: [groups[0], groups[0]]})).length, 1);
});

test('docking a split view preserves foreign refs and subtree geometry without duplicating overlaps', async () => {
  const { dockPaneGroup } = await import('../shared/panes/groups.ts');
  const { parseTiles, layoutTiles, tileKeys } = await import('../shared/panes/tiles.ts');
  const foreign = JSON.stringify(['remote', 'c']);
  const d = JSON.stringify(['h', 'd']);
  const current = { version: 1 as const, panes: JSON.stringify([['h', 'a', a], ['h', 'b', b]]), tiles: JSON.stringify(['row', [a, b], [0.5, 0.5]]), focusedKey: a };
  const incoming = { version: 1 as const, panes: JSON.stringify([['h', 'b', b], ['remote', 'c', foreign], ['h', 'd', d]]), tiles: JSON.stringify(['col', [b, foreign, d], [0.2, 0.2, 0.6]]), focusedKey: foreign };
  const docked = dockPaneGroup(current, incoming, a, 'bottom');
  const refs = JSON.parse(docked.panes) as string[][];
  assert.deepEqual(new Set(refs.map(r => r[2])), new Set([a, b, foreign, d]));
  assert.equal(refs.length, 4);
  const tree = parseTiles(docked.tiles);
  assert.equal(tileKeys(tree).length, 4);
  const rectangles = layoutTiles(tree, { x: 0, y: 0, width: 1000, height: 800 }, 0).rects;
  assert.ok(rectangles.get(foreign)!.y >= rectangles.get(a)!.y + rectangles.get(a)!.height);
  assert.ok(rectangles.get(d)!.height > rectangles.get(foreign)!.height);
  assert.deepEqual(dockPaneGroup(current, current, a, 'bottom'), current);
});

test('docking a saved split beside a solo pane retains focus and incoming proportions', async () => {
  const { dockPaneGroup } = await import('../shared/panes/groups.ts');
  const { parseTiles, layoutTiles } = await import('../shared/panes/tiles.ts');
  const solo = JSON.stringify(['solo-host', 'selected']);
  const current = { version: 1 as const, panes: JSON.stringify([['solo-host', 'selected', solo, 420]]), tiles: JSON.stringify(solo), focusedKey: solo };
  const docked = dockPaneGroup(current, resized, solo, 'right');
  assert.notEqual(docked, current);
  assert.equal(docked.focusedKey, solo);
  assert.deepEqual(JSON.parse(docked.panes), [['solo-host', 'selected', solo, 420], ['h', 'a', a], ['h', 'b', b]]);
  const rectangles = layoutTiles(parseTiles(docked.tiles), { x: 0, y: 0, width: 1000, height: 800 }, 0).rects;
  assert.deepEqual(rectangles.get(solo), { x: 0, y: 0, width: 500, height: 800 });
  assert.deepEqual(rectangles.get(a), { x: 500, y: 0, width: 350, height: 800 });
  assert.deepEqual(rectangles.get(b), { x: 850, y: 0, width: 150, height: 800 });
});
