import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWakeController } from '../mobile/src/services/wakeWord.ts';
import { registerWakeAudioGuard, releaseWakeAudio } from '../mobile/src/services/wakeAudioGuard.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

function setup({ unavailable = false, stop, start, record = async () => true } = {}) {
  const calls = [];
  const gate = { active: true, permission: true, speaking: false, playing: false };
  const controller = createWakeController({
    engine: unavailable ? null : {
      isAvailable: () => true,
      async start(id) { calls.push(['start', id]); await start?.(); },
      async stop(id) { calls.push(['stop', id]); await stop?.(); },
    },
    eligibility: () => !gate.active || gate.speaking || gate.playing ? 'busy' : gate.permission ? 'ready' : 'permission',
    canRecord: () => gate.active,
    async record(...args) { calls.push(['record']); return record(...args); },
    publish: () => {},
  });
  return { controller, calls, gate, get id() { return calls.findLast(([verb]) => verb === 'start')?.[1]; } };
}

test('initializes the native listener once and coalesces repeated stops', async () => {
  const h = setup();
  await Promise.all([h.controller.start(), h.controller.start()]);
  h.controller.onEvent({ runId: h.id, kind: 'listening' });
  assert.equal(h.controller.snapshot().phase, 'listening');
  await Promise.all([h.controller.stop(), h.controller.stop()]);
  assert.deepEqual(h.calls, [['start', h.id], ['stop', h.id]]);
  assert.equal(h.controller.snapshot().released, true);
});

test('one wake event acquires the recorder after microphone release without stopping video', async () => {
  const release = Promise.withResolvers();
  const video = { open: true };
  const h = setup({ stop: () => release.promise, record: async () => {
    assert.ok(video.open);
    return true;
  } });
  await h.controller.start();
  const event = { runId: h.id, kind: 'wake' };
  h.controller.onEvent(event);
  h.controller.onEvent(event);
  await flush();
  assert.deepEqual(h.calls, [['start', h.id], ['stop', h.id]]);
  assert.equal(h.controller.snapshot().count, 1);
  assert.equal(h.controller.snapshot().released, false);
  release.resolve();
  await flush();
  assert.deepEqual(h.calls.at(-1), ['record']);
  assert.equal(h.controller.snapshot().acquired, true);
  assert.ok(video.open);
});

test('manual activation waits for the same release and works without the native module', async () => {
  const h = setup();
  await h.controller.start();
  await h.controller.activate();
  assert.deepEqual(h.calls, [['start', h.id], ['stop', h.id], ['record']]);
  const oldApk = setup({ unavailable: true });
  await oldApk.controller.start();
  assert.equal(oldApk.controller.snapshot().error, 'unavailable');
  await oldApk.controller.activate();
  assert.deepEqual(oldApk.calls, [['record']]);
});

test('permission denial, speech and local playback block the wake listener', async () => {
  const h = setup();
  h.gate.permission = false;
  await h.controller.start();
  assert.equal(h.controller.snapshot().error, 'permission');
  h.gate.permission = true;
  h.gate.speaking = true;
  await h.controller.start();
  assert.equal(h.controller.snapshot().error, 'busy');
  h.gate.speaking = false;
  h.gate.playing = true;
  await h.controller.start();
  assert.deepEqual(h.calls, []);
});

test('a native runtime or initialization failure cleans up and allows an explicit retry', async () => {
  const h = setup();
  await h.controller.start();
  h.controller.onEvent({ runId: h.id, kind: 'error', code: 'runtime' });
  await flush();
  assert.equal(h.controller.snapshot().error, 'runtime');
  assert.equal(h.controller.snapshot().released, true);
  await h.controller.start();
  assert.notEqual(h.calls[0][1], h.id);
  const failed = setup({ start: async () => { throw Error('native'); } });
  await failed.controller.start();
  assert.equal(failed.controller.snapshot().error, 'runtime');
  assert.equal(failed.controller.snapshot().released, true);
});

test('a failed release blocks the recorder and other audio until stop succeeds', async () => {
  let fail = true;
  const h = setup({ stop: async () => { if (fail) throw Error('busy'); } });
  await h.controller.start();
  await h.controller.activate();
  assert.equal(h.controller.snapshot().error, 'release');
  assert.ok(!h.calls.some(([verb]) => verb === 'record'));
  const unregister = registerWakeAudioGuard(h.controller.stop);
  try {
    assert.equal(await releaseWakeAudio(), false);
    fail = false;
    assert.equal(await releaseWakeAudio(), true);
    assert.equal(h.controller.snapshot().released, true);
  } finally { unregister(); }
});

for (const trigger of ['backgrounding', 'session termination', 'speech suspension']) {
  test(`${trigger} cancels the handoff and rejects the old native callback`, async () => {
    const release = Promise.withResolvers();
    const h = setup({ stop: () => release.promise });
    await h.controller.start();
    const oldId = h.id;
    h.controller.onEvent({ runId: oldId, kind: 'wake' });
    const stopped = h.controller.stop();
    release.resolve();
    await stopped;
    await flush();
    assert.ok(!h.calls.some(([verb]) => verb === 'record'));
    await h.controller.start();
    assert.notEqual(h.id, oldId);
    h.controller.onEvent({ runId: oldId, kind: 'wake' });
    assert.equal(h.controller.snapshot().count, 1);
    assert.equal(h.controller.snapshot().phase, 'starting');
  });
}

test('stopping during recorder preparation invalidates the acquisition', async () => {
  const prepared = Promise.withResolvers();
  let began = false;
  const h = setup({ record: async (release, current) => {
    assert.equal(await release(), true);
    await prepared.promise;
    if (current()) began = true;
    return began;
  } });
  const activation = h.controller.activate();
  await flush();
  await h.controller.stop();
  prepared.resolve();
  await activation;
  assert.equal(began, false);
  assert.equal(h.controller.snapshot().phase, 'idle');
});
