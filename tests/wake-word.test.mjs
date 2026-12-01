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

test('late wake events release the detector when recording, speech or permission changed', async () => {
  for (const [field, value] of [['recording', true], ['speaking', true], ['playing', true], ['permission', false]]) {
    const h = setup();
    await h.controller.start();
    h.gate[field] = value;
    h.controller.onEvent({ runId: h.id, kind: 'wake' });
    await flush();
    assert.deepEqual(h.calls, [['start', h.id], ['stop', h.id]]);
    assert.equal(h.controller.snapshot().released, true);
  }
});

test('native startup failures preserve the diagnostic category and release before retry', async () => {
  for (const code of ['engine', 'audio', 'permission', 'runtime']) {
    const h = setup();
    await h.controller.start();
    const failedId = h.id;
    h.controller.onEvent({ runId: failedId, kind: 'error', code });
    await flush();
    assert.equal(h.controller.snapshot().error, code);
    assert.equal(h.controller.snapshot().released, true);
    assert.deepEqual(h.calls, [['start', failedId], ['stop', failedId]]);
    await h.controller.start();
    assert.notEqual(h.id, failedId);
    h.controller.onEvent({ runId: failedId, kind: 'error', code });
    await flush();
    assert.equal(h.controller.snapshot().error, null);
  }
  const failed = setup({ start: async () => { throw Error('native'); } });
  await failed.controller.start();
  assert.equal(failed.controller.snapshot().error, 'runtime');
  assert.equal(failed.controller.snapshot().released, true);
});

test('Android wake module exports consumer rules for the Sherpa JNI field and constructor names', () => {
  const native = new URL('../mobile/modules/walklin-wake-word/android/', import.meta.url);
  const gradle = readFileSync(new URL('build.gradle', native), 'utf8');
  const rules = readFileSync(new URL('consumer-rules.pro', native), 'utf8');
  assert.match(gradle, /consumerProguardFiles ['"]consumer-rules\.pro['"]/);
  assert.match(rules, /^-keep class com\.k2fsa\.sherpa\.onnx\.\*\* \{ \*; \}$/m);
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


test('Hands-Free Mode is off by default, requires an active session, and stops when disabled', async () => {
  const src = readFileSync(new URL('../mobile/src/components/WakeWordControls.tsx', import.meta.url), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const calls = [], slots = [];
  let enabled = false, active = false;
  let cursor, effects, listener, id, interval, onFocus, releaseFocus;
  let nativeListeners = 0;
  const native = {
    isAvailable: () => true,
    async start(runId) { id = runId; calls.push('arm'); },
    async stop() { calls.push('release'); },
    addListener(_, callback) { nativeListeners++; listener = callback; return { remove() {} }; },
  };
  const audio = {
    micPermission: true, recordingBusy: false, recordingBusyRef: { current: false },
    voiceState: 'idle', micPermission: true, recorderState: { isRecording: false, durationMillis: 0 },
    audioRecorder: { isRecording: false }, playerStatus: { playing: false },
    hasActiveAudio: () => audio.audioRecorder.isRecording,
    needsRecordingCleanup: () => false,
    async cancelRecording() { calls.push('cancel recording'); },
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
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'android' }, Linking: { openSettings: async () => {} }, Switch: 'Switch', Text: 'Text', TextInput: 'TextInput', View: 'View' },
    expo: { requireOptionalNativeModule: () => native },
    'expo-router': { useFocusEffect: fn => {
      if (!onFocus) effects.push(() => { releaseFocus = fn(); });
      onFocus = fn;
    } },
    '../state/AssistantProvider': { useWalklin: () => ({
      preferences: { language: 'English', wakeEnabled: enabled, voiceFeedbackEnabled: true, loaded: true }, assistant: {
        state: active ? 'active' : 'inactive', activeSession: active ? { session_id: 's' } : null, pairedDevice: { access_token: 'owner' }, permission: { granted: true },
        ownsActiveCamera: () => true, audio,
      },
    }) },
    '../services/speechService': { isSpeechActive: () => false, speakToCompletion: async () => true },
    '../services/wakeAudioGuard': { registerWakeAudioGuard: () => () => {} },
    '../services/wakeWord': wakeWord,
    '../services/conversation': conversation,
    '../services/walklinApi': { askWalklin: async () => ({ answer: 'A cup.', language: 'en' }), hasCameraFrame: async () => true, transcribeAudio: async () => ({ text: 'What is there?' }) },
    '../constants/aiCopy': { English: { question: 'Question', questions: 'Ask', cloud: 'Cloud sharing', cloudUsed: 'Cloud used' }, French: { question: 'Question', questions: 'Demander', cloud: 'Partage cloud', cloudUsed: 'Cloud utilise' } },
    '../constants/copy': { English: { duration: 'Duration', cancelRecording: 'Cancel recording' } },
    './ui': { Button: 'Button', Notice: 'Notice', Card: 'Card', styles: { body: { color: '#fff' } } },
  };
  const exports = {};
  vm.runInNewContext(js, { exports, require: key => imports[key], __DEV__: false, AbortController, setInterval(fn) { interval = fn; return 1; }, clearInterval() {} });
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
    const tree = exports.default();
    effects.forEach(effect => effect());
    return tree;
  }
  const button = (tree, label) => find(tree, node => node?.props?.label === label);
  render();
  interval();
  await flush();
  assert.deepEqual(calls, []);
  enabled = true;
  render();
  interval();
  await flush();
  assert.deepEqual(calls, [], 'enabled preference alone must never start the microphone');
  active = true;
  const tree = render();
  assert.ok(button(tree, 'Ask Walklin'));
  assert.equal(find(tree, node => node?.type === 'Switch'), undefined);
  interval();
  await flush();
  assert.deepEqual(calls, ['arm']);
  assert.equal(typeof listener, 'function');
  releaseFocus();
  await flush();
  interval();
  await flush();
  assert.deepEqual(calls, ['arm', 'release'], 'navigation away disarms without rearming on the other tab');
  releaseFocus = onFocus();
  interval();
  await flush();
  assert.deepEqual(calls, ['arm', 'release', 'arm']);
  assert.equal(nativeListeners, 1);
  enabled = false;
  render();
  interval();
  await flush();
  assert.deepEqual(calls, ['arm', 'release', 'arm', 'release']);
});
