import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from '../shared/panes/tiles.ts';

const leaf = (key: string): T.Tile => ({ kind: 'leaf', key });
const row = (keys: string[]): T.Tile => ({ kind: 'split', dir: 'row', children: keys.map(leaf), sizes: keys.map(() => 1 / keys.length) });
const rects = (root: T.Tile | null) => T.layoutTiles(root, { x: 0, y: 0, width: 1000, height: 800 }, 0).rects;

test('automatic grid retains every pane and aligns four panes in two rows and columns', () => {
  const grid = T.gridTiles(row(['a', 'b', 'c', 'd']));
  assert.deepEqual(new Set(T.tileKeys(grid)), new Set(['a', 'b', 'c', 'd']));
  const positions = [...rects(grid).values()];
  assert.equal(new Set(positions.map(r => r.x)).size, 2);
  assert.equal(new Set(positions.map(r => r.y)).size, 2);
  assert.ok(positions.every(r => r.width === 500 && r.height === 400));
});

test('explicit balance restores equal shares; settling retains manual divider sizes', () => {
  const manual: T.Tile = { kind: 'split', dir: 'row', children: [leaf('a'), leaf('b')], sizes: [0.7, 0.3] };
  const after = T.insertTile(manual, 'c', 'b', 'bottom');
  const settled = T.settleTiles(manual, after);
  assert.deepEqual(T.tileKeys(settled), ['a', 'b', 'c']);
  assert.equal(rects(settled).get('a')?.width, 700);
  const balanced = T.balanceTiles(manual);
  assert.equal(rects(balanced).get('a')?.width, 500);
  assert.equal(rects(balanced).get('b')?.width, 500);
});

test('focus follows existing panes and directional neighbors', () => {
  const grid = T.gridTiles(row(['a', 'b', 'c', 'd']));
  assert.equal(T.resolveFocusedKey(grid, 'a'), 'a');
  assert.ok(T.tileKeys(grid).includes(T.resolveFocusedKey(grid, 'missing')!));
  assert.equal(T.resolveFocusedKey(null, 'a'), null);
  const right = T.adjacentTile(grid, 'a', 'right');
  assert.ok(right && right !== 'a');
  assert.equal(T.adjacentTile(grid, 'a', 'left'), null);
});

test('rectangular grid segment resize preserves the opposite column and transpose geometry', () => {
  const grid = T.gridTiles(row(['a', 'b', 'c', 'd']));
  const before = rects(grid);
  const segment = T.segmentDivider(grid, [], 0, 0);
  assert.deepEqual(rects(segment.root), before);
  const split = T.splitAt(segment.root, segment.path)!;
  const resized = T.setSplitSizes(segment.root, segment.path, T.dragDivider(split.sizes, segment.index, 100, 800, 0));
  const after = rects(resized);
  assert.deepEqual(after.get('b'), before.get('b'));
  assert.deepEqual(after.get('d'), before.get('d'));
  assert.notDeepEqual(after.get('a'), before.get('a'));
  assert.notDeepEqual(after.get('c'), before.get('c'));
  const nextSegment = T.segmentDivider(resized, [], 0, 1);
  assert.deepEqual(rects(nextSegment.root), after);
  const other = T.splitAt(resized, [1])!;
  const resizedOther = T.setSplitSizes(resized, [1], T.dragDivider(other.sizes, 0, -80, 800, 0));
  const both = rects(resizedOther);
  assert.deepEqual(both.get('a'), after.get('a'));
  assert.deepEqual(both.get('c'), after.get('c'));
  assert.notDeepEqual(both.get('b'), after.get('b'));
  assert.notDeepEqual(both.get('d'), after.get('d'));
});
