import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPaneLayout, setPaneLayout, migratePaneLayout, projectPaneLayout, validatePaneLayout } from '../shared/panes/layout-rpc.ts';

const empty = { version: 1 as const, panes: '[]', tiles: 'null', focusedKey: null };
const populated = { version: 1 as const, panes: '[["host-a","agent-a","a"]]', tiles: '"a"', focusedKey: 'a' };

test('pane layout RPC exposes the host-scoped revision contract', () => {
  assert.equal(getPaneLayout.name, 'panes.layout.get');
  assert.equal(setPaneLayout.name, 'panes.layout.set');
  assert.deepEqual(getPaneLayout.input.parse({}), {});
  assert.deepEqual(setPaneLayout.input.parse({ expectedRevision: 0, layout: populated }), { expectedRevision: 0, layout: populated });
  assert.deepEqual(getPaneLayout.output.parse({ hostId: 'host-a', revision: 0, layout: null }), { hostId: 'host-a', revision: 0, layout: null });
  assert.deepEqual(getPaneLayout.output.parse({ hostId: 'host-a', revision: 1, layout: empty }), { hostId: 'host-a', revision: 1, layout: empty });
  for (const status of ['saved', 'conflict'] as const) {
    assert.deepEqual(setPaneLayout.output.parse({ status, hostId: 'host-a', revision: 2, layout: populated }), { status, hostId: 'host-a', revision: 2, layout: populated });
  }
});

test('pane layout RPC rejects malformed revisions, versions, and responses', () => {
  for (const expectedRevision of [-1, 0.5, '1', null]) {
    assert.equal(setPaneLayout.input.safeParse({ expectedRevision, layout: empty }).success, false);
  }
  assert.equal(setPaneLayout.input.safeParse({ expectedRevision: 0, layout: { ...empty, version: 2 } }).success, false);
  assert.equal(setPaneLayout.output.safeParse({ status: 'unknown', hostId: 'host-a', revision: 1, layout: empty }).success, false);
});


test('legacy migration preserves widths and projection removes foreign host panes and focus', () => {
  const a = JSON.stringify(['host-a', 'a']);
  const b = JSON.stringify(['host-b', 'b']);
  const panes = JSON.stringify([['host-a', 'a', a, 450], ['host-b', 'b', b, 600]]);
  const tiles = JSON.stringify(['row', [a, b], [0.7, 0.3]]);
  const migrated = migratePaneLayout(panes, tiles, b);
  assert.equal(migrated.focusedKey, b);
  const projected = projectPaneLayout(migrated, 'host-a');
  assert.deepEqual(JSON.parse(projected.panes), [['host-a', 'a', a, 450]]);
  assert.equal(JSON.parse(projected.tiles), a);
  assert.equal(projected.focusedKey, a);
  assert.equal(validatePaneLayout(projected, 'host-a'), true);
  assert.equal(validatePaneLayout(migrated, 'host-a'), false);
});
