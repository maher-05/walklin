import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../mobile/node_modules/typescript/lib/typescript.js';
import * as wakeWord from '../mobile/src/services/wakeWord.ts';
import * as conversation from '../mobile/src/services/conversation.ts';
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
    eligibility: () => !gate.active || gate.speaking || gate.playing || gate.recording ? 'busy' : gate.permission ? 'ready' : 'permission',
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


for (const outcome of ['finish', 'cancel', 'fail']) {
  test(`one-shot wake can be rearmed after question recording: ${outcome}`, async () => {
    const begin = Promise.withResolvers();
    let recording = false;
    const h = setup({ record: async () => {
      if (!await begin.promise) return false;
      recording = true;
      return true;
    } });
    h.gate.recording = false;
    await h.controller.start();
    const firstId = h.id;
    h.controller.onEvent({ runId: firstId, kind: 'wake' });
    await flush();
    assert.equal(h.controller.snapshot().phase, 'acquiring');
    await h.controller.start();
    assert.equal(h.id, firstId);

    begin.resolve(outcome !== 'fail');
    await flush();
    assert.equal(h.controller.snapshot().acquired, outcome !== 'fail');
    assert.equal(h.controller.snapshot().error, outcome === 'fail' ? 'recorder' : null);
    assert.equal(h.controller.snapshot().released, true);
    assert.equal(h.controller.snapshot().phase, 'idle');
    if (recording) {
      h.gate.recording = true;
      await h.controller.start();
      assert.equal(h.id, firstId);
      if (outcome === 'cancel') await h.controller.stop();
      h.gate.recording = false;
    }

    assert.equal(h.calls.filter(([verb]) => verb === 'start').length, 1);
    await h.controller.start();
    assert.notEqual(h.id, firstId);
    assert.equal(h.controller.snapshot().error, null);
    h.controller.onEvent({ runId: firstId, kind: 'wake' });
    assert.equal(h.controller.snapshot().count, 1);
  });
}


test('wake panel reveals live recording, then offers the saved clip or allows cancellation and rearming', async () => {
  const src = readFileSync(new URL('../mobile/src/components/WakeWordControls.tsx', import.meta.url), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const calls = [], slots = [];
  let cursor, effects, listener, id, revealCount = 0;
  const native = {
    isAvailable: () => true,
    async start(runId) { id = runId; calls.push('arm'); },
    async stop() { calls.push('release'); },
    addListener(_, callback) { listener = callback; return { remove() {} }; },
  };
  const audio = {
    micPermission: true, recordingBusy: false, recordingBusyRef: { current: false },
    voiceState: 'idle', recorderState: { isRecording: false, durationMillis: 0 },
    audioRecorder: { isRecording: false }, playerStatus: { playing: false },
    hasActiveAudio: () => audio.audioRecorder.isRecording,
    async startRecording(release, current) {
      assert.equal(await release(), true);
      assert.equal(current(), true);
      calls.push('record');
      audio.voiceState = 'listening';
      audio.audioRecorder.isRecording = true;
      audio.recorderState = { isRecording: true, durationMillis: 3200 };
      return true;
    },
    async stopRecording() {
      audio.voiceState = 'completed';
      audio.audioRecorder.isRecording = false;
      audio.recorderState.isRecording = false;
      audio.recordingUri = 'file:///question.m4a';
    },
    async cancelRecording() {
      await audio.stopRecording();
      audio.voiceState = 'cancelled';
      audio.recordingUri = null;
    },
  };
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useCallback: fn => fn,
      useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
      useState(initial) { const index = cursor++; return [slots[index] ??= initial, value => { slots[index] = value; }]; },
      useLayoutEffect(fn, deps) {
        const index = cursor++;
        if (!slots[index] || deps.some((value, i) => value !== slots[index][i])) {
          slots[index] = deps;
          effects.push(fn);
        }
      },
    },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'android' }, Text: 'Text' },
    expo: { requireOptionalNativeModule: () => native },
    'expo-router': { useFocusEffect: fn => { effects.push(fn); } },
    '../state/AssistantProvider': { useWalklin: () => ({
      preferences: { language: 'English' }, assistant: {
        state: 'active', activeSession: { session_id: 's' }, pairedDevice: { access_token: 'owner' },
        ownsActiveCamera: () => true, audio,
      },
    }) },
    '../services/speechService': { isSpeechActive: () => false },
    '../services/wakeAudioGuard': { registerWakeAudioGuard: () => () => {} },
    '../services/wakeWord': wakeWord,
    '../services/conversation': conversation,
    '../services/walklinApi': {},
    '../constants/copy': { English: { duration: 'Duration', cancelRecording: 'Cancel recording' } },
    './ui': { Button: 'Button', Notice: 'Notice', Card: 'Card', styles: {} },
  };
  const exports = {};
  vm.runInNewContext(js, { exports, require: key => imports[key], __DEV__: true, setInterval() {}, clearInterval() {} });
  const props = { openRecorder: () => calls.push('tools'), revealRecording: () => { revealCount++; } };
  function find(value, predicate) {
    if (predicate(value)) return value;
    for (const child of [value?.props?.children].flat()) {
      if (child) {
        const match = find(child, predicate);
        if (match) return match;
      }
    }
  }
  function render() {
    cursor = 0;
    effects = [];
    const tree = exports.default(props);
    effects.forEach(effect => effect());
    return tree;
  }
  const button = (tree, label) => find(tree, node => node?.props?.label === label);
  button(render(), 'Pause hands-free').props.onPress();
  for (const finish of [true, false]) {
    const arm = button(render(), 'Start wake listener');
    assert.equal(arm.props.disabled, false);
    arm.props.onPress();
    await flush();
    listener({ runId: id, kind: 'wake' });
    await flush();
    const active = render();
    assert.ok(find(active, value => value === 'Listening to your question...'));
    assert.ok(find(active, value => value?.props?.accessibilityLabel === 'Duration: 00:03'));
    assert.equal(button(active, 'Start wake listener'), undefined);
    button(active, finish ? 'Finish recording' : 'Cancel recording').props.onPress();
    await flush();
    const idle = render();
    assert.equal(button(idle, 'Start wake listener').props.disabled, false);
    const tools = button(idle, 'Open recording tools');
    if (finish) tools.props.onPress();
    else assert.equal(tools, undefined);
  }
  assert.equal(revealCount, 2);
  assert.deepEqual(calls, ['arm', 'release', 'record', 'tools', 'arm', 'release', 'record']);
});
