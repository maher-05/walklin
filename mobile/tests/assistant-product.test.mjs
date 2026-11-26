import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation } from '../src/services/conversation.ts';
import { resolveApiBaseUrl } from '../src/services/apiConfig.ts';

function fixture() {
  let time = 0;
  let ready = true;
  let state;
  const calls = [];
  const recorder = {
    status: () => ({ isRecording: true, durationMillis: time, metering: -70 }),
    finish: async () => { calls.push('finish'); return 'file:///question.m4a'; },
    cancel: async () => { calls.push('cancel'); },
  };
  const api = {
    transcribe: async uri => { calls.push(uri); return { text: 'Read this' }; },
    ask: async question => { calls.push(question); return { answer: 'Walklin', language: 'en' }; },
    speak: async ({ answer }) => { calls.push(answer); return true; },
  };
  const conversation = createConversation({
    ready: () => ready,
    canArm: () => false,
    arm: () => {},
    publish: value => { state = value; },
    classify: () => 'question',
    now: () => time,
  });
  return {
    api, recorder, conversation, calls, state: () => state,
    advance: ms => { time += ms; conversation.tick(); },
    setReady: value => { ready = value; },
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('manual recording ignores hands-free silence and tap-to-stop transcribes, asks and speaks once', async () => {
  const { api, recorder, conversation, calls, state, advance } = fixture();
  assert.equal(conversation.begin(recorder, api, false), true);
  assert.equal(conversation.begin(recorder, api, false), false);
  advance(7000);
  await flush();
  assert.equal(state().phase, 'recording');
  assert.deepEqual(calls, []);
  conversation.finish();
  conversation.finish();
  await flush();
  assert.deepEqual(calls, ['finish', 'file:///question.m4a', 'Read this', 'Walklin']);
  assert.equal(state().answer.answer, 'Walklin');
});

test('typed questions wait for an eligible camera, bypass transcription and share the answer path', async () => {
  const { api, conversation, calls, state, setReady } = fixture();
  setReady(false);
  assert.equal(conversation.submit('Read this', api), false);
  setReady(true);
  assert.equal(conversation.submit('  ', api), false);
  assert.equal(conversation.submit('  Read this   ', api), true);
  assert.equal(conversation.submit('Second question', api), false);
  await flush();
  assert.deepEqual(calls, ['Read this', 'Walklin']);
  assert.equal(state().question, 'Read this');
});

test('retry submits the accepted text once without a second recording or transcription', async () => {
  const { api, recorder, conversation, calls, state } = fixture();
  conversation.begin(recorder, { ...api, ask: async () => { throw new Error('Frame unavailable'); } }, false);
  conversation.finish();
  await flush();
  assert.equal(state().retryable, true);
  assert.equal(conversation.retry(api), true);
  assert.equal(conversation.retry(api), false);
  await flush();
  assert.deepEqual(calls, ['finish', 'file:///question.m4a', 'Read this', 'Walklin']);
  assert.equal(state().retryable, false);
});

test('cancelling a typed turn fences the late response and clears retry', async () => {
  const { api, conversation, calls, state } = fixture();
  let complete;
  let requestSignal;
  conversation.submit('Read this', { ...api, ask: (_, signal) => {
    requestSignal = signal;
    return new Promise(resolve => { complete = resolve; });
  } });
  conversation.cancel();
  assert.equal(requestSignal.aborted, true);
  complete({ answer: 'late result', language: 'en' });
  await flush();
  assert.equal(state().answer, null);
  assert.equal(state().retryable, false);
  assert.deepEqual(calls, []);
});

test('standalone accepts HTTPS and private-LAN HTTP, but rejects public HTTP and loopback', () => {
  assert.equal(resolveApiBaseUrl('https://walklin.example/api/v1/'), 'https://walklin.example/api/v1');
  assert.equal(resolveApiBaseUrl('http://192.168.0.20:8000/api/v1'), 'http://192.168.0.20:8000/api/v1');
  for (const invalid of [undefined, 'http://203.0.113.8:8000/api/v1', 'http://localhost:8000/api/v1',
    'http://169.254.10.3:8000/api/v1', 'https://localhost/api/v1', 'https://user:secret@walklin.example/api/v1']) {
    assert.throws(() => resolveApiBaseUrl(invalid));
  }
});
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as wakeWord from '../src/services/wakeWord.ts';
import * as conversationService from '../src/services/conversation.ts';

test('hands-free wake requires an active camera session and explicit opt-in, then releases on blur', async () => {
  const source = readFileSync(new URL('../src/components/WakeWordControls.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const calls = [];
  const effects = [];
  const events = new Map();
  let interval, listener, runId, guard, readyPrompt, epoch = 0;
  const audio = {
    micPermission: true, audioRecorder: { isRecording: false }, recorderState: { durationMillis: 0 },
    hasActiveAudio: () => audio.audioRecorder.isRecording,
    needsRecordingCleanup: () => false,
    startRecording: async (release, current) => {
      assert.equal(await release(), true);
      assert.equal(current(), true);
      calls.push('record');
      audio.audioRecorder.isRecording = true;
      return true;
    },
    cancelRecording: async () => { calls.push('cancel'); audio.audioRecorder.isRecording = false; },
  };
  const assistant = {
    audio, pairedDevice: { access_token: 'phone' }, activeSession: { session_id: 'session' }, permission: { granted: true }, state: 'active',
    ownsActiveCamera: () => assistant.state === 'active',
    handleMainPress: async mode => {
      assert.equal(mode, 'wake');
      calls.push('start session');
      assistant.activeSession = { session_id: 'session' };
      assistant.state = 'active';
    },
  };
  const engine = {
    isAvailable: () => true,
    addListener: (_, fn) => { listener = fn; return { remove() {} }; },
    start: async id => { runId = id; calls.push('arm'); },
    stop: async () => { calls.push('release wake'); },
  };
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useLayoutEffect: fn => effects.push(fn),
      useCallback: fn => fn,
      useRef: current => ({ current }),
      useState: value => [value, () => {}],
    },
    'react-native': { Switch: 'Switch', Platform: { OS: 'android' }, AppState: {
      currentState: 'active',
      addEventListener: (name, fn) => { events.set(name, fn); return { remove() {} }; },
    } },
    'expo-router': { useFocusEffect: fn => effects.push(fn) },
    expo: { requireOptionalNativeModule: () => engine },
    '../state/AssistantProvider': { useWalklin: () => ({
      assistant, preferences: { language: 'English', wakeEnabled: true, voiceFeedbackEnabled: true, loaded: true },
    }) },
    '../services/speechService': {
      isSpeechActive: () => false,
      speakToCompletion: async (message, language) => {
        assert.match(message, /listening/);
        assert.equal(language, 'english');
        assert.equal(await guard(), true);
        calls.push('prompt');
        return new Promise(resolve => { readyPrompt = resolve; });
      },
    },
    '../services/walklinApi': { hasCameraFrame: async (id, token) => {
      assert.equal(id, 'session');
      assert.equal(token, 'phone');
      calls.push('frame');
      return true;
    }, askWalklin: async () => ({ answer: 'A cup.', language: 'en' }), transcribeAudio: async () => ({ text: 'What is there?' }) },
    '../services/wakeAudioGuard': { registerWakeAudioGuard: fn => { guard = fn; return () => {}; } },
    '../services/wakeWord': wakeWord,
    '../services/conversation': conversationService,
    '../constants/aiCopy': { English: {}, French: {} },
    '../constants/copy': { English: {} },
    './ui': { styles: { body: { color: '#fff' } } },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, require: key => imports[key], __DEV__: false, AbortController,
    performance: { now: () => epoch }, setInterval: fn => { interval = fn; }, clearInterval() {},
  });
  const tree = exports.default();
  const findSwitch = node => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'Switch') return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const found = findSwitch(child);
      if (found) return found;
    }
    return null;
  };
  const cleanups = effects.map(effect => effect());
  interval();
  await flush();
  assert.deepEqual(calls, []);
  const handsFreeSwitch = findSwitch(tree);
  assert.ok(handsFreeSwitch, 'Hands-Free Mode switch is present for an active session');
  handsFreeSwitch.props.onValueChange(true);
  await flush();
  assert.deepEqual(calls, ['arm']);
  listener({ runId, kind: 'wake' });
  listener({ runId, kind: 'wake' });
  await flush();
  assert.deepEqual(calls, ['arm', 'release wake', 'frame', 'prompt']);
  readyPrompt(true);
  await flush();
  assert.deepEqual(calls, ['arm', 'release wake', 'frame', 'prompt', 'record']);
  events.get('blur')();
  await flush();
  epoch += 1000;
  interval();
  await flush();
  assert.deepEqual(calls, ['arm', 'release wake', 'frame', 'prompt', 'record', 'cancel']);
  cleanups.reverse().forEach(cleanup => { if (typeof cleanup === 'function') cleanup(); });
});
