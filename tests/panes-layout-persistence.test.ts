import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPaneLayoutStore } from '../server/core/pane-layout.ts';

const empty = { version: 1 as const, panes: '[]', tiles: 'null', focusedKey: null };
const key = JSON.stringify(['host-a', 'agent-a']);
const populated = { version: 1 as const, panes: JSON.stringify([['host-a', 'agent-a', key]]), tiles: JSON.stringify(key), focusedKey: key };

test('layout persistence distinguishes absent from saved empty and detects stale writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atrium-pane-layout-'));
  try {
    const file = join(dir, 'layout.json');
    const store = createPaneLayoutStore(file, 'host-a');
    const absent = await store.get();
    assert.equal(absent.layout, null);
    const saved = await store.set(absent.revision, empty);
    assert.equal(saved.status, 'saved');
    const reload = createPaneLayoutStore(file, 'host-a');
    assert.deepEqual((await reload.get()).layout, empty);
    const stale = await reload.set(absent.revision, populated);
    assert.equal(stale.status, 'conflict');
    assert.deepEqual(stale.layout, empty);
    assert.deepEqual((await reload.get()).layout, empty);
    const next = await reload.set(saved.revision, populated);
    assert.equal(next.status, 'saved');
    assert.deepEqual((await createPaneLayoutStore(file, 'host-a').get()).layout, populated);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('simultaneous writes from the same revision have exactly one winner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atrium-pane-cas-'));
  try {
    const file = join(dir, 'layout.json');
    const a = createPaneLayoutStore(file, 'host-a');
    const b = createPaneLayoutStore(file, 'host-a');
    const results = await Promise.all([a.set(0, empty), b.set(0, populated)]);
    assert.deepEqual(results.map(r => r.status).sort(), ['conflict', 'saved']);
    const winner = results.find(r => r.status === 'saved')!;
    assert.deepEqual((await a.get()).layout, winner.layout);
    assert.deepEqual(results.find(r => r.status === 'conflict')!.layout, winner.layout);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('corrupt on-disk state fails closed and is not overwritten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atrium-pane-corrupt-'));
  try {
    const file = join(dir, 'layout.json');
    await writeFile(file, '{broken');
    const store = createPaneLayoutStore(file, 'host-a');
    await assert.rejects(store.get());
    await assert.rejects(store.set(0, empty));
    await assert.rejects(createPaneLayoutStore(file, 'host-a').get());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('foreign-host layout is rejected without changing saved state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atrium-pane-host-'));
  try {
    const store = createPaneLayoutStore(join(dir, 'layout.json'), 'host-b');
    await assert.rejects(store.set(0, populated));
    assert.equal((await store.get()).layout, null);
    assert.equal((await store.get()).revision, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
