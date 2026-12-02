import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../mobile/node_modules/typescript/lib/typescript.js';

function load(file, imports = {}, globals = {}) {
  const source = readFileSync(new URL(`../mobile/src/${file}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  const wakeGuard = { releaseWakeAudio: async () => true };
  imports = { './wakeAudioGuard': wakeGuard, '../services/wakeAudioGuard': wakeGuard, ...imports };
  vm.runInNewContext(code, { exports, require: key => { assert.ok(key in imports, key); return imports[key]; }, setTimeout, clearTimeout, AbortController, ...globals });
  return exports;
}
function mount(file, name, imports, args = [], globals = {}, renderOutput = value => value, allowCleanupUpdates = false) {
  const slots = [], cleanups = [];
  let cursor = 0, effects, current, mounted = true;
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useSyncExternalStore: (_, snapshot) => snapshot(),
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { assert.ok(mounted, 'update after unmount'); slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((value, n) => value !== slots[i].deps[n])) slots[i] = { fn, deps }; return slots[i].fn; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || deps.some((value, n) => value !== slots[i][n])) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = effect(); }); } },
  };
  react.useLayoutEffect = react.useEffect;
  const hook = load(file, { react, ...imports }, globals)[name];
  function render(next = args) { args = next; cursor = 0; effects = []; current = renderOutput(hook(...args)); for (const effect of effects) effect(); }
  async function flush() { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); render(); } }
  render();
  return { render, flush, get current() { return current; }, unmount() {
    mounted = allowCleanupUpdates;
    cleanups.forEach(cleanup => cleanup?.());
    mounted = false;
  } };
}
const copy = load('constants/copy.ts');
const colors = load('constants/colors.ts');
const theme = load('constants/theme.ts', { './colors': colors });
const jsx = (type, props) => ({ type, props });
const natives = Object.fromEntries(['View', 'Text', 'Pressable', 'ActivityIndicator', 'KeyboardAvoidingView', 'ScrollView', 'Switch'].map(name => [name, name]));
const ui = load('components/ui.tsx', {
  'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { ...natives, StyleSheet: { create: value => value }, Platform: { OS: 'android' } },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' }, '../constants/theme': theme,
});

test('camera AI fences cancelled results, sends questions on a separate tap, and distinguishes 504 from 401', async () => {
  const requests = [], spoken = [], listeners = new Set();
  const api = load('services/walklinApi.ts', { './apiConfig': {}, 'expo-file-system': {}, 'expo/fetch': {} });
  let authLoss = 0, sessionEnds = 0, cloudConsent = false;
  const state = {
    preferences: { language: 'English', getCloudConsent: () => cloudConsent },
    assistant: {
      state: 'active',
      activeSession: { session_id: 's', device_id: 'phone', language: 'en' },
      pairedDevice: { device_id: 'phone', access_token: 'owner' },
      ownsActiveCamera: () => true,
      invalidateAuthentication: () => { authLoss++; },
      acknowledgeEndedSession: () => { sessionEnds++; },
      readRecognizedText: (...args) => spoken.push(args),
      audio: { recordingUri: 'file:///clip.m4a', recorderState: {}, recordingBusy: false },
    },
  };
  const screen = mount('components/CameraAi.tsx', 'default', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ...natives, Switch: 'Switch', TextInput: 'TextInput', AppState: {
      addEventListener: (_, callback) => { listeners.add(callback); return { remove: () => listeners.delete(callback) }; },
    } },
    '../constants/aiCopy': load('constants/aiCopy.ts'),
    '../state/AssistantProvider': { useWalklin: () => state },
    '../services/aiApi': {
      RecordingUnavailableError: class extends Error {},
      requestAi: (_, __, action, signal) => new Promise((resolve, reject) => requests.push({ action, signal, resolve, reject })),
      validQuestion: value => !!value.trim(),
      recordingFile: () => ({}),
    },
    '../services/walklinApi': api,
    './ui': ui,
  }, [{ openRecorder() {} }], {}, tree => {
    const session = tree.props.children[1];
    return session.type(session.props);
  });
  function find(node, label, prop = 'label') {
    if (node?.props?.[prop] === label) return node;
    for (const child of [node?.props?.children].flat()) {
      const match = child && find(child, label, prop);
      if (match) return match;
    }
  }
  function tap(label) { find(screen.current, label).props.onPress(); }
  try {
    tap('Read camera text');
    tap('Read camera text');
    assert.equal(requests.length, 1);
    screen.render();
    tap('Cancel waiting');
    assert.equal(requests[0].signal.aborted, true);
    tap('Transcribe recording');
    requests[0].resolve({ kind: 'ocr', text: 'stale', language: 'en' });
    requests[1].resolve({ kind: 'transcribe', text: 'What objects?', language: 'en' });
    await screen.flush();
    assert.deepEqual(spoken, []);
    tap('Use transcript as question');
    screen.render();
    assert.equal(requests.length, 2);
    tap('Ask about objects or text');
    assert.equal(requests[2].action.question, 'What objects?');
    listeners.forEach(listener => listener('background'));
    assert.equal(requests[2].signal.aborted, true);
    screen.render();
    const toggleConsent = value => { cloudConsent = value; };
    assert.equal(find(screen.current, 'Allow Gemini for this request', 'accessibilityLabel'), undefined);
    toggleConsent(true);
    screen.render();
    toggleConsent(false);
    tap('Describe the scene with the visual model');
    assert.equal(requests[3].action.cloudConsent, false);
    requests[3].resolve({ kind: 'visual-questions', text: 'A cup.', language: 'en' });
    await screen.flush();
    toggleConsent(true);
    tap('Describe the scene with the visual model');
    assert.equal(requests[4].action.cloudConsent, true);
    requests[4].resolve({ kind: 'visual-questions', text: 'A cup.', language: 'en' });
    await screen.flush();
    toggleConsent(false);
    tap('Describe the scene with the visual model');
    assert.equal(requests[5].action.cloudConsent, false);
    requests[5].resolve({ kind: 'visual-questions', text: 'A cup.', language: 'en' });
    await screen.flush();
    tap('Detect objects');
    requests[6].reject(new api.ApiError(504));
    await screen.flush();
    assert.equal(authLoss, 0);
    assert.equal(requests.length, 7);
    assert.ok(find(screen.current, 'The request timed out. The server may still be processing.', 'text'));
    tap('Retry request');
    assert.equal(requests[7].action.kind, 'objects');
    requests[7].reject(new api.ApiError(401));
    await screen.flush();
    assert.equal(authLoss, 1);
    tap('Detect objects');
    requests[8].reject(new api.ApiError(404));
    await screen.flush();
    assert.equal(sessionEnds, 0);
    assert.ok(find(screen.current, 'This AI service is unavailable. Check the server and model configuration.', 'text'));
    tap('Retry request');
    requests[9].reject(new api.ApiError(404, 'session_not_found'));
    await screen.flush();
    assert.equal(sessionEnds, 1);
  } finally { screen.unmount(); }
});

test('manual, typed and hands-free Ask keep the camera and retry the same question after a route 404', async t => {
  let cloudConsent = false;
  for (const mode of ['manual', 'typed', 'hands-free']) await t.test(mode, async () => {
    const requests = [], ended = [];
    cloudConsent = false;
    let interval, onWake, runId, now = 0, authLoss = 0;
    let askStatus = 404, askDetail = 'Not Found', pendingAsk;
    const audio = {
      micPermission: true, audioRecorder: { isRecording: false }, recorderState: { durationMillis: 0 },
      hasActiveAudio: () => audio.audioRecorder.isRecording,
      needsRecordingCleanup: () => false,
      async startRecording() { audio.audioRecorder.isRecording = true; return true; },
      async stopRecording() { audio.audioRecorder.isRecording = false; return 'clip.m4a'; },
      async cancelRecording() { audio.audioRecorder.isRecording = false; },
    };
    const assistant = {
      state: 'active', activeSession: { session_id: 's' }, pairedDevice: { access_token: 'owner' }, audio,
      ownsActiveCamera: (id, token) => id === assistant.activeSession?.session_id && token === assistant.pairedDevice?.access_token,
      acknowledgeEndedSession(id, token, message) {
        ended.push([id, token, message]);
        assistant.activeSession = null;
        assistant.state = 'stopped';
      },
      invalidateAuthentication() { authLoss++; assistant.pairedDevice = null; },
    };
    const question = 'What do you see?';
    const engine = {
      isAvailable: () => true, async start(id) { runId = id; }, async stop() {},
      addListener(_, listener) { onWake = listener; return { remove() {} }; },
    };
    class Recording extends Blob {
      name = 'clip.m4a';
      exists = true;
      constructor() { super(['audio']); }
    }
    const lifetime = new AbortController();
    const api = load('services/walklinApi.ts', {
      './apiConfig': { backendConnection: {
        getUrl: () => 'https://walklin.test',
        beginRequest: () => ({ signal: lifetime.signal, finish() {} }),
      } },
      'expo-file-system': { File: Recording },
      'expo/fetch': { fetch: async (url, options) => {
        const path = new URL(url).pathname;
        assert.equal(options.headers.Authorization, 'Bearer owner');
        requests.push({ path, body: options.body });
        let status = 200;
        let data;
        switch (path) {
          case '/sessions/s/transcribe': data = { text: question, language: 'en' }; break;
          case '/webrtc/sessions/s/stats': data = { buffered_frames: 1 }; break;
          case '/sessions/s/ask':
            if (pendingAsk) await pendingAsk.promise;
            status = askStatus;
            data = status === 200 ? {
              request_id: 'answer', session_id: 's', question, answer: 'A cup.', language: 'en',
              capability: 'object_detection', provider: 'local', uncertainty: '', cloud_used: false,
              processing_ms: 5, source_frame_captured_at: '2026-01-01T12:00:00Z',
            } : { detail: askDetail };
            break;
          default: assert.fail(`Unexpected request: ${path}`);
        }
        return { status, ok: status === 200, text: async () => JSON.stringify(data) };
      } },
    }, { FormData });
    const cleanFocus = [];
    const screen = mount('components/WakeWordControls.tsx', 'default', {
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'react-native': { ...natives, TextInput: 'TextInput', Platform: { OS: 'android' }, AppState: {
        currentState: 'active', addEventListener: () => ({ remove() {} }),
      } },
      'expo-router': { useFocusEffect: fn => { if (!cleanFocus.length) cleanFocus.push(fn()); } },
      expo: { requireOptionalNativeModule: () => engine },
      '../state/AssistantProvider': { useWalklin: () => ({
        assistant, preferences: { language: 'English', wakeEnabled: mode === 'hands-free', loaded: true, voiceFeedbackEnabled: false, getCloudConsent: () => cloudConsent },
      }) },
      '../services/speechService': { isSpeechActive: () => false },
      '../services/walklinApi': api,
      '../services/wakeWord': load('services/wakeWord.ts'),
      '../services/conversation': load('services/conversation.ts'),
      '../services/wakeAudioGuard': { registerWakeAudioGuard: () => () => {} },
      '../constants/aiCopy': load('constants/aiCopy.ts'),
      '../constants/copy': copy,
      './ui': ui,
    }, [], { __DEV__: false, performance: { now: () => now }, setInterval: fn => { interval = fn; }, clearInterval() {} }, undefined, true);
    function find(node, prop, value) {
      if (node?.props?.[prop] === value) return node;
      for (const child of [node?.props?.children].flat()) {
        const match = child && find(child, prop, value);
        if (match) return match;
      }
    }
    const tap = label => find(screen.current, 'label', label).props.onPress();
    const asks = () => requests.filter(({ path }) => path.endsWith('/ask')).map(({ body }) => JSON.parse(body));
    const transcripts = () => requests.filter(({ path }) => path.endsWith('/transcribe'));
    try {
      if (mode === 'typed') {
        const input = find(screen.current, 'accessibilityLabel', 'Question (up to 300 characters)');
        input.props.onChangeText(question);
        screen.render();
        tap('Ask about objects or text');
      } else if (mode === 'manual') {
        tap('Ask Walklin');
        await screen.flush();
        tap('Stop recording');
      } else {
        interval();
        await screen.flush();
        onWake({ runId, kind: 'wake' });
        await screen.flush();
        for (const [durationMillis, metering] of [[200, -20], [400, -20], [1600, -65]]) {
          now = durationMillis;
          audio.recorderState = { durationMillis, metering };
          interval();
        }
      }
      await screen.flush();
      assert.equal(assistant.state, 'active');
      assert.deepEqual(ended, []);
      assert.equal(authLoss, 0);
      assert.ok(find(screen.current, 'text', 'Ask Walklin is unavailable on the connected server. You can keep using the camera and retry when the service is available.'));
      assert.deepEqual([...find(screen.current, 'selectable', true).props.children], ['Your question', '\n', question]);
      assert.deepEqual(asks(), [{ question, cloud_consent: false }]);

      askStatus = 200;
      cloudConsent = true;
      tap('Retry request');
      await screen.flush();
      assert.equal(assistant.activeSession.session_id, 's');
      assert.deepEqual(asks(), [{ question, cloud_consent: false }, { question, cloud_consent: true }]);
      assert.equal(transcripts().length, mode === 'typed' ? 0 : 1);
      assert.equal(find(screen.current, 'selectable', true).props.children.at(-1), question);
      assert.equal(find(screen.current, 'style', ui.styles.sectionTitle).props.children.at(-1), 'A cup.');

      const input = find(screen.current, 'accessibilityLabel', 'Question (up to 300 characters)');
      const submit = async () => {
        input.props.onChangeText(question);
        screen.render();
        tap('Ask about objects or text');
        await screen.flush();
      };
      if (mode === 'typed') {
        pendingAsk = Promise.withResolvers();
        askStatus = 404;
        askDetail = 'Session not found';
        await submit();
        tap('Cancel');
        pendingAsk.resolve();
        pendingAsk = undefined;
        await screen.flush();
        assert.deepEqual(ended, []);
        assert.equal(find(screen.current, 'label', 'Retry request'), undefined);

        askStatus = 403;
        await submit();
        assert.equal(assistant.state, 'active');
        assert.ok(find(screen.current, 'text', 'The phone that owns the session must submit this request.'));
        assert.equal(find(screen.current, 'label', 'Retry request'), undefined);
        askStatus = 401;
        askDetail = 'Invalid or expired access token.';
        await submit();
        assert.equal(authLoss, 1);
        assert.deepEqual(ended, []);
      } else {
        [askStatus, askDetail] = mode === 'manual' ? [409, 'Session has ended'] : [404, 'Session not found'];
        await submit();
        assert.deepEqual(ended, [['s', 'owner', 'The camera session ended. Start a new session to continue.']]);
      }
    } finally {
      cleanFocus.forEach(clean => clean());
      screen.unmount();
    }
  });
});

test('mobile preferences hydrate existing settings, persist language and serialize rapid writes', async () => {
  const writes = [], speech = [];
  const values = { '@walklin/voiceFeedbackEnabled': 'false', '@walklin/speechSpeed': 'slow', '@walklin/language': 'French', '@walklin/englishVoice': 'samsung-en' };
  const screen = mount('hooks/usePreferences.ts', 'usePreferences', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async key => values[key], multiSet: async pairs => { writes.push(pairs); for (const [key, value] of pairs) values[key] = value; } } },
    '../services/speechService': { setSpeechSpeed: value => speech.push(value), setSpeechVoice: (language, id) => speech.push(`${language}:${id}`), stopSpeaking: async () => {} },
  });
  await screen.flush();
  assert.equal(screen.current.loaded, true); assert.equal(screen.current.language, 'French'); assert.equal(screen.current.voiceFeedbackEnabled, false); assert.equal(screen.current.speechSpeed, 'slow');
  assert.equal(screen.current.englishVoiceId, 'samsung-en'); assert.equal(screen.current.frenchVoiceId, null); assert.ok(speech.includes('english:samsung-en'));
  assert.equal(writes.length, 0, 'hydration must not overwrite stored settings');
  screen.current.setVoiceFeedback(true); screen.render(); screen.current.setLanguage('English'); screen.render(); screen.current.setSpeed('fast'); screen.current.setEnglishVoice('new-en'); await screen.flush();
  assert.equal(values['@walklin/language'], 'English'); assert.equal(values['@walklin/voiceFeedbackEnabled'], 'true'); assert.equal(values['@walklin/speechSpeed'], 'fast');
  assert.equal(values['@walklin/englishVoice'], 'new-en');
  assert.ok(speech.includes('fast')); screen.unmount();
});

test('Gemini consent and Hands-Free Mode start OFF and persist independently across restarts', async () => {
  const storage = new Map([['@walklin/wakeEnabled', 'true']]);
  const open = () => mount('hooks/usePreferences.ts', 'usePreferences', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async key => storage.get(key) ?? null,
      multiSet: async entries => { for (const [key, value] of entries) storage.set(key, value); },
    } },
    '../services/speechService': { setSpeechSpeed() {}, stopSpeaking: async () => {} },
  });
  const first = open();
  await first.flush();
  assert.equal(first.current.getCloudConsent(), false);
  assert.equal(first.current.wakeEnabled, false, 'the former wake feature gate is not a hands-free opt-in');
  first.current.setCloudConsent(true);
  first.current.setWakeEnabled(true);
  assert.equal(first.current.getCloudConsent(), true);
  await first.flush();
  first.unmount();
  const restarted = open();
  await restarted.flush();
  assert.equal(restarted.current.cloudConsent, true);
  assert.equal(restarted.current.wakeEnabled, true);
  restarted.current.setCloudConsent(false);
  assert.equal(restarted.current.getCloudConsent(), false, 'subsequent requests see withdrawal before render');
  await restarted.flush();
  restarted.unmount();
  const last = open();
  await last.flush();
  assert.equal(last.current.getCloudConsent(), false);
  assert.equal(last.current.wakeEnabled, true);
  last.unmount();
});

test('launch and reconnection auto-enroll once per reachable state without touching camera or microphone', () => {
  let connection = { ready: false, url: null, switching: false };
  let health = { status: 'checking' };
  let enrollments = 0;
  const assistant = {
    pairedDevice: null, signedOut: false, enroll: () => enrollments++,
    audio: { recorderState: {}, playerStatus: {}, hasActiveAudio: () => false },
  };
  const provider = mount('state/AssistantProvider.tsx', 'AssistantProvider', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@react-native-async-storage/async-storage': { default: {} },
    '../services/apiConfig': { backendConnection: { subscribe() {}, initialize() {}, getSnapshot: () => connection } },
    '../services/speechService': {},
    '../hooks/useBackendHealth': { useBackendHealth: () => health },
    '../hooks/useAssistantSession': { useAssistantSession: () => assistant },
    '../hooks/usePreferences': { usePreferences: () => ({ language: 'English' }) },
    '../hooks/useQuestions': { useQuestions() {} },
    '../hooks/useDashboardRequests': { useDashboardRequests: () => ({ requests: [], finishVoiceDecision() {} }) },
    '../hooks/useDashboardVoice': { useDashboardVoice() {} },
    '../hooks/useProactiveAlerts': { useProactiveAlerts: () => ({ lastAlert: null }) },
  }, [{ children: 'screens' }]);
  connection = { ...connection, ready: true, url: 'https://backend.test/api/v1' };
  health = { status: 'offline' }; provider.render();
  assert.equal(enrollments, 0);
  health = { status: 'online' }; provider.render(); provider.render();
  assert.equal(enrollments, 1);
  assistant.pairedDevice = { access_token: 'valid' }; provider.render();
  health = { status: 'offline' }; provider.render();
  health = { status: 'online' }; provider.render();
  assert.equal(enrollments, 1);
  assistant.pairedDevice = null; provider.render();
  assert.equal(enrollments, 2, 'expired credentials trigger fresh enrollment');
  assistant.signedOut = true; provider.render();
  health = { status: 'offline' }; provider.render();
  health = { status: 'online' }; provider.render();
  assert.equal(enrollments, 2);
  provider.unmount();
});

test('mobile requests poll in foreground, announce once, prevent duplicate decisions and reject stale requests', async () => {
  const listeners = new Set(), timers = new Map(), decisions = [], speech = [], signals = [], announcementSignals = [];
  const pending = id => ({ request_id: id, dashboard_name: `Dashboard ${id}`, status: 'pending', expires_at: new Date(Date.now() + 120000).toISOString() });
  let found = [pending('A')], timerId = 0, finish, authLoss = 0, authFailure = false, audioBusy = true;
  const app = { currentState: 'active', addEventListener: (_, listener) => { listeners.add(listener); return { remove: () => listeners.delete(listener) }; } };
  const api = load('services/walklinApi.ts', { './apiConfig': {}, 'expo-file-system': {}, 'expo/fetch': {} });
  const screen = mount('hooks/useDashboardRequests.ts', 'useDashboardRequests', {
    'react-native': { AppState: app },
    '../services/walklinApi': api,
    '../services/dashboardLinks': {
      isPendingRequest: item => item.status === 'pending' && Date.parse(item.expires_at) > Date.now(),
      async getDashboardRequests(token, signal) {
        assert.equal(token, 'phone-token');
        signals.push(signal);
        if (authFailure) throw new api.ApiError(401);
        return found;
      },
      decideDashboardRequest(token, id, decision) {
        decisions.push([token, id, decision]);
        return new Promise(resolve => { finish = resolve; });
      },
    },
    '../services/speechService': { isSpeechActive: () => false, speak: async (message, _, { signal }) => {
      speech.push(message); announcementSignals.push(signal);
    } },
  }, ['phone-token', 'English', true, () => audioBusy, () => authLoss++], {
    setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  async function poll() {
    const [id, { fn, ms }] = [...timers.entries()][0];
    assert.equal(ms, 2000);
    timers.delete(id);
    fn();
    await screen.flush();
  }
  const appState = value => { app.currentState = value; listeners.forEach(listener => listener(value)); };
  try {
    await screen.flush();
    assert.equal(screen.current.requests[0].request_id, 'A');
    assert.equal(speech.length, 0);
    audioBusy = false;
    await poll(); await poll();
    assert.deepEqual(speech, ['Dashboard A wants to view your camera. Do you approve?']);
    const first = screen.current.decide('A', 'approve');
    assert.equal(announcementSignals[0].aborted, true, 'acknowledging a request stops its queued announcement');
    await screen.current.decide('A', 'reject');
    assert.deepEqual(decisions, [['phone-token', 'A', 'approve']]);
    finish(); await first; await poll();
    assert.equal(screen.current.requests.length, 0, 'an in-flight poll cannot revive the handled request');
    found = [pending('B'), { ...pending('expired'), expires_at: '2000-01-01T00:00:00Z' }];
    await poll();
    await screen.current.decide('expired', 'approve');
    const rejection = screen.current.decide('B', 'reject');
    assert.equal(announcementSignals[1].aborted, true);
    assert.deepEqual(decisions.at(-1), ['phone-token', 'B', 'reject']);
    finish(); await rejection;
    appState('background');
    await screen.flush();
    assert.equal(signals.at(-1).aborted, true);
    assert.equal(timers.size, 0);
    await screen.current.decide('B', 'approve');
    assert.equal(decisions.length, 2);
    authFailure = true;
    appState('active');
    await screen.flush();
    assert.equal(authLoss, 1);
    assert.equal(screen.current.requests.length, 0);
    assert.equal(timers.size, 0);
  } finally { screen.unmount(); }
});

function dashboardVoiceFixture({ action = 'approve', prompt, denied = false, interpret, confirm, handsFree = false } = {}) {
  const calls = [], listeners = new Set();
  const timers = new Map(); let timerId = 0, clips = 0;
  const request = { request_id: 'request-a', dashboard_name: 'Dashboard A', status: 'pending', expires_at: new Date(Date.now() + 90000).toISOString() };
  const other = { ...request, request_id: 'request-b', dashboard_name: 'Dashboard B' };
  const app = { currentState: 'active', addEventListener: (_, callback) => {
    listeners.add(callback); return { remove: () => listeners.delete(callback) };
  } };
  const owner = Symbol('audio');
  const challenge = { action, id: 'private-confirmation', expiresAt: Date.now() + 60000 };
  const audio = {
    micPermission: true,
    reserveRecording: () => ({ owner, release: () => calls.push(['release']) }),
    startRecording: async (_, valid, who) => {
      assert.equal(who, owner); assert.ok(valid()); calls.push(['record']);
      return !denied;
    },
    stopRecording: async who => { assert.equal(who, owner); return `clip-${++clips}`; },
    cancelRecording: async () => { calls.push(['cleanup']); },
  };
  const decision = (...args) => calls.push(['decision', ...args]);
  const args = handsFree
    ? ['phone-token', [request, other], false, true, true, audio, decision, () => calls.push(['auth-lost'])]
    : ['phone-token', [request, other], false, true, audio, decision, () => calls.push(['auth-lost'])];
  const screen = mount('hooks/useDashboardVoice.ts', 'useDashboardVoice', {
    'react-native': { AppState: app },
    '../services/walklinApi': { ApiError: class extends Error {}, RequestTimeoutError: class extends Error {} },
    '../services/dashboardLinks': { isPendingRequest: item => Date.parse(item.expires_at) > Date.now() },
    '../services/dashboardVoice': {
      discardDashboardRecording: uri => calls.push(['discard', uri]),
      async interpretDashboardVoice(...params) {
        calls.push(['interpret', ...params.slice(0, 4)]);
        return interpret ? interpret(...params) : { status: 'awaiting_confirmation', challenge };
      },
      async confirmDashboardVoice(...params) {
        calls.push(['confirm', ...params.slice(0, 4), params[5]]);
        return confirm ? confirm(...params) : { status: 'decided', action };
      },
    },
    '../services/speechService': {
      isSpeechActive: () => false,
      reserveSpeech: who => { assert.equal(who, owner); return () => calls.push(['speech-release']); },
      speakToCompletion: async (message, language, signal) => {
        calls.push(['speak', message, language]);
        if (prompt) return prompt(message, signal);
        return true;
      },
    },
    '../services/conversation': load('services/conversation.ts'),
  }, args, {
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, delay) { timers.set(++timerId, { fn, delay, interval: true }); return timerId; },
    clearInterval(id) { timers.delete(id); },
  });
  async function begin(item = request) { screen.current.begin(item); await screen.flush(); }
  async function utterance() { await screen.current.record(request.request_id); await screen.current.submit(request.request_id); await screen.flush(); }
  return { screen, request, other, calls, timers, args, begin, utterance, audio,
    background() { app.currentState = 'background'; listeners.forEach(callback => callback('background')); } };
}

test('dashboard voice uses distinct utterances for authoritative approval and rejection in standby', async () => {
  for (const action of ['approve', 'reject']) {
    const f = dashboardVoiceFixture({ action });
    await f.begin();
    f.screen.current.begin(f.other);
    await f.screen.current.record(f.other.request_id);
    await f.utterance();
    assert.equal(f.calls.some(([event]) => event === 'decision'), false);
    assert.equal(f.screen.current.view.id, f.request.request_id);
    assert.match(f.screen.current.view.prompt, action === 'approve' ? /Confirm dashboard approval/ : /Confirm dashboard rejection/);
    await f.utterance();
    assert.deepEqual(f.calls.find(([event]) => event === 'decision'), ['decision', f.request.request_id, action]);
    assert.deepEqual(f.calls.filter(([event]) => event === 'discard'), [['discard', 'clip-1'], ['discard', 'clip-2']]);
    assert.equal(f.screen.current.view, null);
    f.screen.unmount();
  }
});

test('dashboard voice fails closed on ambiguous intent and mismatched confirmation', async () => {
  for (const first of [true, false]) {
    const f = dashboardVoiceFixture(first
      ? { interpret: () => ({ status: 'uncertain', reason: 'low_evidence' }) }
      : { confirm: () => ({ status: 'uncertain', reason: 'mismatched_confirmation' }) });
    await f.begin(); await f.utterance();
    if (!first) await f.utterance();
    assert.equal(f.calls.some(([event]) => event === 'decision'), false);
    assert.match(f.screen.current.feedback, first ? /unclear/ : /did not match/);
    assert.equal(f.screen.current.view, null);
    f.screen.unmount();
  }
});

test('dashboard TTS failure is request-scoped and a successful retry clears its warning', async () => {
  let attempt = 0;
  const f = dashboardVoiceFixture({ handsFree: true, prompt: () => ++attempt > 1 });
  await f.screen.current.begin(f.request, true);
  await f.screen.flush();
  assert.match(f.screen.current.feedback, /Voice confirmation service is unavailable/);
  f.screen.current.cancel(f.request.request_id);
  await f.screen.flush();
  assert.equal(f.screen.current.feedback, '');

  await f.screen.current.begin(f.request, true);
  await f.screen.flush();
  assert.equal(f.screen.current.feedback, '');
  assert.equal(f.screen.current.view.phase, 'recording');
  f.screen.current.cancel(f.request.request_id);
  f.screen.unmount();
});

test('dashboard voice transport sends only documented multipart fields and validates request and action', async () => {
  const sent = [];
  let response;
  function body() {
    return { fields: [['audio', 'fake-clip']], append(name, value) { this.fields.push([name, value]); } };
  }
  const api = load('services/dashboardVoice.ts', {
    'expo/fetch': { fetch() {} }, 'expo-file-system': { File: class {} },
    './aiApi': { transcriptionBody: (_, cap) => { assert.equal(cap, 4 * 1024 * 1024); return body(); } },
    './walklinApi': { async apiRequest(path, options, token) {
      sent.push({ path, fields: options.body.fields, token });
      return response;
    } },
  });
  const signal = new AbortController().signal;
  const confirmation = 'vc_private_confirmation_test';
  response = { request_id: 'A/B', status: 'awaiting_confirmation', recognized_action: 'reject',
    confirmation_id: confirmation, confirmation_expires_at: new Date(Date.now() + 60000).toISOString(), reason: null };
  const interpreted = await api.interpretDashboardVoice('A/B', 'mobile-test', 'clip-one', 'fr', signal);
  assert.equal(interpreted.challenge.action, 'reject');
  response = { request_id: 'A/B', status: 'approved', recognized_action: 'approve', reason: null, link_id: 'link' };
  await assert.rejects(api.confirmDashboardVoice('A/B', 'mobile-test', 'clip-two', 'fr', signal, interpreted.challenge), /Invalid voice response/);
  response = { request_id: 'A/B', status: 'rejected', recognized_action: 'reject', reason: null, link_id: null };
  assert.equal((await api.confirmDashboardVoice('A/B', 'mobile-test', 'clip-two', 'fr', signal, interpreted.challenge)).action, 'reject');
  assert.equal(sent[0].path, '/mobile/dashboard-connection-requests/A%2FB/voice/interpret');
  assert.equal(sent[1].path, '/mobile/dashboard-connection-requests/A%2FB/voice/confirm');
  assert.equal(JSON.stringify(sent[0].fields), JSON.stringify([['audio', 'fake-clip'], ['language', 'fr']]));
  assert.equal(JSON.stringify(sent[1].fields), JSON.stringify([['audio', 'fake-clip'], ['language', 'fr'], ['confirmation_id', confirmation]]));
  assert.ok(sent.every(item => item.token === 'mobile-test' && !item.path.includes(confirmation)));
});

test('dashboard voice waits for TTS and releases its lease on microphone denial', async () => {
  const speech = Promise.withResolvers();
  const f = dashboardVoiceFixture({ prompt: () => speech.promise, denied: true });
  await f.begin();
  await f.screen.current.record(f.request.request_id);
  assert.equal(f.calls.some(([event]) => event === 'record'), false);
  speech.resolve(true);
  await f.screen.flush();
  await f.screen.current.record(f.request.request_id);
  await f.screen.flush();
  assert.match(f.screen.current.feedback, /Microphone unavailable/);
  assert.equal(f.calls.some(([event]) => event === 'interpret'), false);
  assert.ok(f.calls.some(([event]) => event === 'release'));
  f.screen.unmount();
});

test('dashboard voice cancels on touch, request removal, backend change, expiry and background', async () => {
  for (const event of ['touch', 'removed', 'backend', 'expired', 'background']) {
    const result = Promise.withResolvers();
    const f = dashboardVoiceFixture({ interpret: () => result.promise });
    await f.begin();
    await f.screen.current.record(f.request.request_id);
    const pending = f.screen.current.submit(f.request.request_id);
    await f.screen.current.submit(f.request.request_id);
    await f.screen.flush();
    assert.equal(f.calls.filter(([name]) => name === 'interpret').length, 1);
    if (event === 'touch') f.screen.current.cancel(f.request.request_id);
    else if (event === 'removed') f.screen.render([f.args[0], [f.other], ...f.args.slice(2)]);
    else if (event === 'backend') f.screen.render([undefined, ...f.args.slice(1)]);
    else if (event === 'expired') [...f.timers.values()][0].fn();
    else f.background();
    result.resolve({ status: 'awaiting_confirmation', challenge: { action: 'approve', id: 'late', expiresAt: Date.now() + 60000 } });
    await pending; await f.screen.flush();
    assert.equal(f.screen.current.view, null);
    assert.equal(f.calls.filter(([name]) => name === 'speak').length, 1);
    assert.ok(f.calls.some(([name]) => name === 'cleanup'));
    assert.equal(f.calls.some(([name]) => name === 'decision'), false);
    f.screen.unmount();
  }
});

test('a late confirmation response after backgrounding cannot update the phone decision', async () => {
  const response = Promise.withResolvers();
  const f = dashboardVoiceFixture({ confirm: () => response.promise });
  await f.begin(); await f.utterance();
  await f.screen.current.record(f.request.request_id);
  const confirming = f.screen.current.submit(f.request.request_id);
  await f.screen.flush();
  assert.equal(f.calls.filter(([event]) => event === 'confirm').length, 1);
  f.background();
  response.resolve({ status: 'decided', action: 'approve' });
  await confirming; await f.screen.flush();
  assert.equal(f.screen.current.view, null);
  assert.equal(f.calls.some(([event]) => event === 'decision'), false);
  f.screen.unmount();

  const recording = dashboardVoiceFixture();
  await recording.begin();
  await recording.screen.current.record(recording.request.request_id);
  recording.background();
  await recording.screen.flush();
  assert.ok(recording.calls.some(([event]) => event === 'cleanup'));
  assert.ok(recording.calls.some(([event]) => event === 'release'));
  assert.equal(recording.calls.some(([event]) => event === 'interpret'), false);
  assert.equal(recording.timers.size, 0);
  recording.screen.unmount();
});

test('failed preference reads never overwrite saved data with defaults and late hydration is ignored', async () => {
  let writes = 0;
  const make = getItem => mount('hooks/usePreferences.ts', 'usePreferences', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem, multiSet: async () => { writes++; } } },
    '../services/speechService': { setSpeechSpeed() {}, stopSpeaking: async () => {} },
  });
  const failed = make(async () => { throw new Error('storage unavailable'); }); await failed.flush();
  assert.equal(failed.current.saveFailed, true); assert.equal(failed.current.loaded, true); assert.equal(writes, 0); failed.unmount();
  const resolves = []; const late = make(() => new Promise(resolve => resolves.push(resolve)));
  late.unmount(); resolves.forEach(resolve => resolve('French')); await new Promise(resolve => setImmediate(resolve)); assert.equal(writes, 0);
});

test('backend health is serial, distinguishes failure from pairing, and pauses probes in background', async () => {
  const listeners = new Set(), timers = new Map(), requests = [];
  let timerId = 0;
  const screen = mount('hooks/useBackendHealth.ts', 'useBackendHealth', {
    'react-native': { AppState: { currentState: 'active', addEventListener: (_, listener) => { listeners.add(listener); return { remove: () => listeners.delete(listener) }; } } },
    '../services/walklinApi': { checkBackend: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) },
  }, [], { setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id) });
  screen.current.refresh(); screen.current.refresh(); assert.equal(requests.length, 1);
  requests[0].resolve({ status: 'ok' }); await screen.flush(); assert.equal(screen.current.status, 'online'); assert.equal(timers.size, 1);
  listeners.forEach(listener => listener('background')); assert.equal(timers.size, 0);
  screen.current.refresh(); assert.equal(requests.length, 1);
  listeners.forEach(listener => listener('active')); assert.equal(requests.length, 2);
  requests[1].reject(new Error('offline')); await screen.flush(); assert.equal(screen.current.status, 'offline');
  screen.current.refresh(); assert.equal(requests.length, 3); screen.unmount(); requests[2].resolve({ status: 'ok' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 0); assert.equal(listeners.size, 0);
});

test('saved questions keep existing local storage, reject duplicate submissions and confirm deletion', async () => {
  const writes = [], alerts = []; let finish;
  const screen = mount('hooks/useQuestions.ts', 'useQuestions', {
    'react-native': { Alert: { alert: (...args) => alerts.push(args) } }, '../constants/copy': copy,
    '../services/speechService': { speak: async () => {} },
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async () => '[]', setItem: (key, value) => { writes.push([key, value]); return new Promise(resolve => { finish = resolve; }); }, removeItem: async key => writes.push([key, null]) } },
  }, ['English']);
  await screen.flush(); screen.current.setText('  Where is the exit?  '); screen.render(); const save = screen.current.save; const first = save(); await save();
  assert.equal(writes.length, 1); finish(); await first; await screen.flush();
  assert.equal(screen.current.items[0].text, 'Where is the exit?'); assert.equal(screen.current.message, 'saved');
  screen.current.clear(); assert.equal(writes.length, 1); alerts[0][2][1].onPress(); await screen.flush();
  assert.equal(writes[1][1], null); assert.equal(screen.current.items.length, 0); screen.unmount();
});

test('question save confirmation captures its locale and replay retains that spoken language', async () => {
  const spoken = [];
  const speech = load('services/speechService.ts', {
    'expo-speech': {
      stop: async () => {},
      getAvailableVoicesAsync: async () => [
        { identifier: 'english', language: 'en-US' },
        { identifier: 'french', language: 'fr-FR' },
      ],
      speak: (message, options) => spoken.push({ message, options }),
    },
  });
  let releaseFirstWrite;
  let deferWrite = true;
  const storage = {
    getItem: async () => '[]',
    setItem: () => {
      if (deferWrite) {
        deferWrite = false;
        return new Promise(resolve => { releaseFirstWrite = resolve; });
      }
      return Promise.resolve();
    },
    removeItem: async () => {},
  };
  const screen = mount('hooks/useQuestions.ts', 'useQuestions', {
    'react-native': { Alert: { alert() {} } },
    '../constants/copy': copy,
    '../services/speechService': { speak: (...args) => speech.speak(...args) },
    '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
  }, ['English', true]);
  await screen.flush();
  screen.current.setText('English draft'); screen.render();
  const savingEnglish = screen.current.save();
  screen.render(['French', true]);
  releaseFirstWrite();
  await savingEnglish; await screen.flush();
  assert.equal(spoken[0].message, copy.default.English.saved);
  assert.equal(spoken[0].options.language, 'en-US');
  spoken[0].options.onDone();

  screen.current.setText('Question française'); screen.render();
  await screen.current.save(); await screen.flush();
  assert.equal(spoken[1].message, copy.default.French.saved);
  assert.equal(spoken[1].options.language, 'fr-FR');
  spoken[1].options.onDone();

  screen.render(['English', true]);
  screen.current.setText('English after switching back'); screen.render();
  await screen.current.save(); await screen.flush();
  assert.equal(spoken[2].message, copy.default.English.saved);
  assert.equal(spoken[2].options.language, 'en-US');
  spoken[2].options.onDone();

  screen.render(['French', true]);
  screen.render(['English', true]);
  screen.render(['French', true]);
  screen.current.setText('Question après changements rapides'); screen.render();
  await screen.current.save(); await screen.flush();
  assert.equal(spoken[3].message, copy.default.French.saved);
  assert.equal(spoken[3].options.language, 'fr-FR');
  spoken[3].options.onDone();

  screen.render(['English', true]);
  await speech.replayLastSpeech();
  assert.equal(spoken[4].message, copy.default.French.saved);
  assert.equal(spoken[4].options.language, 'fr-FR');
  screen.unmount();
});

test('question save respects disabled voice feedback and storage failure never announces success', async () => {
  const spoken = [];
  let fail = false;
  const screen = mount('hooks/useQuestions.ts', 'useQuestions', {
    'react-native': { Alert: { alert() {} } },
    '../constants/copy': copy,
    '../services/speechService': { speak: (...args) => { spoken.push(args); } },
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async () => '[]',
      setItem: async () => { if (fail) throw new Error('storage unavailable'); },
      removeItem: async () => {},
    } },
  }, ['English', false]);
  await screen.flush();
  screen.current.setText('Silent confirmation'); screen.render();
  await screen.current.save(); await screen.flush();
  assert.equal(screen.current.message, 'saved');
  assert.equal(spoken.length, 0);

  screen.render(['French', true]);
  fail = true;
  screen.current.setText('Échec de stockage'); screen.render();
  await screen.current.save(); await screen.flush();
  assert.equal(screen.current.message, 'storageError');
  assert.equal(spoken.length, 0);
  screen.unmount();
});

test('English and French cover identical mobile UI keys with honest AI integration labels', () => {
  assert.deepEqual(Object.keys(copy.default.English).sort(), Object.keys(copy.default.French).sort());
  assert.ok(Object.values(copy.default.French).every(value => typeof value === 'string' && value.trim()));
  assert.match(copy.default.English.wakeUnavailable, /not available/); assert.match(copy.default.French.questionsHint, /pas encore connectées/);
});

test('shared controls expose busy/disabled state and screen content uses safe-area edges', () => {
  const button = ui.Button({ label: 'Start assistant', onPress() {}, busy: true });
  assert.equal(button.type, 'Pressable'); assert.equal(button.props.accessibilityLabel, 'Start assistant');
  assert.equal(button.props.disabled, true); assert.equal(button.props.accessibilityState.busy, true);
  const flat = Object.assign({}, ...button.props.style({ pressed: false }).filter(Boolean)); assert.ok(flat.minHeight >= 48);
  const screen = ui.Screen({ children: 'content' }); assert.equal(screen.type, 'SafeAreaView');
  assert.deepEqual(Array.from(screen.props.edges), ['top', 'left', 'right']);
  // Check the declared constraints at compact phone and tablet widths; this is not a Yoga/device visual test.
  for (const width of [320, 360, 412, 600, 840]) {
    const contentWidth = Math.min(width, ui.styles.content.maxWidth) - 2 * ui.styles.content.padding;
    assert.ok(contentWidth > 0 && contentWidth <= width); assert.ok(Number.isFinite(contentWidth / theme.theme.layout.cameraAspect));
  }
});

test('root layout places the assistant owner above Router without a pairing modal', () => {
  const root = load('app/_layout.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider' }, 'expo-status-bar': { StatusBar: 'StatusBar' },
    '../state/AssistantProvider': { AssistantProvider: 'AssistantProvider' },
    '../navigation/AppNavigator': { __esModule: true, default: 'AppNavigator' }, '../components/PairingSheet': { __esModule: true, default: 'PairingSheet' },
  }).default();
  assert.equal(root.type, 'SafeAreaProvider'); assert.equal(root.props.children.type, 'AssistantProvider');
  assert.deepEqual(Array.from(root.props.children.props.children, node => node.type), ['StatusBar', 'AppNavigator']);
});

test('assistant controls localize Start/Stop and paired navigation never re-pairs an active session', () => {
  const paths = []; let enrollments = 0;
  const context = {
    preferences: { language: 'English' }, health: { status: 'online' }, connection: { url: 'https://backend.test/api/v1' },
    assistant: { state: 'inactive', speechStatus: 'idle', sessionSeconds: 0, audio: { recorderState: {}, micPermission: true }, permission: { granted: true },
      setSignedOut() {}, enroll: () => enrollments++, handleMainPress() {} },
  };
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'expo-router': { router: { push: path => paths.push(path) } },
    'react-native': { ...natives, StyleSheet: { create: value => value } },
    '../state/AssistantProvider': { useWalklin: () => context }, '../constants/copy': copy, '../constants/colors': colors,
    '../components/ui': { ...Object.fromEntries(['Badge', 'Button', 'Card', 'Heading', 'Notice', 'Screen'].map(name => [name, name])), styles: ui.styles },
    ...Object.fromEntries(['AssistantOrb', 'CameraPreview', 'CameraAi', 'DevAiTestPanel', 'LocalTools', 'WakeWordControls', 'DashboardRequests'].map(name => [`../components/${name}`, { __esModule: true, default: name }])),
  };
  const screen = mount('screens/DashboardScreen.tsx', 'default', imports, [], { __DEV__: false });
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
  let all = nodes(screen.current);
  assert.ok(all.some(node => node.type === 'Button' && node.props.label === copy.default.English.start));
  assert.ok(!all.some(node => node.type === 'CameraAi'), 'production must not render development-only camera AI controls');
  assert.ok(!all.some(node => node.type === 'DevAiTestPanel'));
  assert.ok(!all.some(node => node.type === 'LocalTools'));
  all.find(node => node.type === 'Button' && node.props.label === 'Connect phone').props.onPress(); assert.equal(enrollments, 1);
  context.preferences.language = 'French'; context.assistant.state = 'active'; context.assistant.isActive = true;
  context.assistant.pairedDevice = { access_token: 'not-rendered' }; screen.render(); all = nodes(screen.current);
  assert.ok(all.some(node => node.type === 'Button' && node.props.label === copy.default.French.stop));
  all.find(node => node.type === 'Pressable').props.onPress(); assert.deepEqual(paths, ['/settings']); assert.equal(enrollments, 1);
  context.assistant.state = 'error'; screen.render();
  assert.ok(nodes(screen.current).some(node => node.type === 'Button' && node.props.label === copy.default.French.retryStop));
  context.connection.url = null;
  context.assistant = { ...context.assistant, state: 'inactive', pairedDevice: null, isActive: false };
  screen.render();
  nodes(screen.current).find(node => node.type === 'Pressable').props.onPress();
  nodes(screen.current).find(node => node.type === 'Button' && node.props.label === copy.default.French.start).props.onPress();
  assert.deepEqual(paths, ['/settings', '/settings', '/settings']);
  assert.equal(enrollments, 1);
  screen.unmount();
});

test('local drafts edit and delete persist first and preserve history after storage failure', async () => {
  let fail = false; const writes = [];
  const original = { id: 'draft', text: 'Original', createdAt: '2026-11-14T10:00:00Z' };
  const screen = mount('hooks/useQuestions.ts', 'useQuestions', {
    'react-native': { Alert: { alert() {} } }, '../constants/copy': copy, '../services/speechService': { speak: async () => {} },
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async () => JSON.stringify([original]), setItem: async (key, value) => { if (fail) throw new Error('full'); writes.push(JSON.parse(value)); }, removeItem: async () => {},
    } },
  }, ['English']);
  await screen.flush(); screen.current.edit(screen.current.items[0]); screen.render();
  screen.current.setText('Revised'); screen.render(); await screen.current.save(); await screen.flush();
  assert.equal(screen.current.items[0].text, 'Revised'); assert.equal(screen.current.items[0].createdAt, original.createdAt);
  assert.equal(screen.current.editingId, null); assert.equal(writes.length, 1);
  fail = true; await screen.current.remove('draft'); await screen.flush();
  assert.equal(screen.current.items.length, 1); assert.equal(screen.current.message, 'storageError');
  fail = false; await screen.current.remove('draft'); await screen.flush(); assert.equal(screen.current.items.length, 0);
  screen.unmount();
});

test('unreadable question history is never overwritten by a new draft', async () => {
  let writes = 0;
  const screen = mount('hooks/useQuestions.ts', 'useQuestions', {
    'react-native': { Alert: { alert() {} } }, '../constants/copy': copy, '../services/speechService': { speak: async () => {} },
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async () => { throw new Error('unreadable'); }, setItem: async () => writes++, removeItem: async () => writes++ } },
  }, ['English']);
  await screen.flush(); screen.current.setText('New'); screen.render(); await screen.current.save();
  assert.equal(writes, 0); assert.equal(screen.current.message, 'storageError'); screen.unmount();
});

test('speech replay retains the last real spoken message and handles unavailable voices', async () => {
  const spoken = []; let voices = [{ identifier: 'fr', language: 'fr-FR' }]; const statuses = [];
  const speech = load('services/speechService.ts', { 'expo-speech': { stop: async () => {}, getAvailableVoicesAsync: async () => voices, speak: (message, options) => spoken.push({ message, options }) } });
  speech.subscribeSpeech(status => statuses.push(status));
  await speech.replayLastSpeech(); assert.equal(spoken.length, 0);
  await speech.speak('Bonjour', 'french'); speech.setSpeechSpeed('slow'); await speech.replayLastSpeech();
  assert.equal(spoken.length, 2); assert.equal(spoken[1].message, 'Bonjour'); assert.equal(spoken[1].options.rate, 0.7);
  voices = []; await speech.replayLastSpeech(); assert.equal(spoken.length, 2); assert.equal(statuses.at(-1), 'unavailable'); assert.equal(speech.getSpeechIssue(), 'voice_unavailable');
  voices = [{ identifier: 'fr', language: 'fr-FR' }]; await speech.speak('Bonjour encore', 'french'); spoken.at(-1).options.onDone(); assert.equal(speech.getSpeechIssue(), null);
  await speech.stopSpeaking(); assert.equal(statuses.at(-1), 'idle');
});

test('speech voice selection uses the chosen Samsung voice and falls back when it disappears', async () => {
  const spoken = [];
  let voices = [
    { identifier: 'system-en', name: 'System English', language: 'en-US', quality: 'Default' },
    { identifier: 'samsung-en', name: 'Samsung English', language: 'en-US', quality: 'Enhanced' },
  ];
  const speech = load('services/speechService.ts', {
    'expo-speech': {
      stop: async () => {},
      getAvailableVoicesAsync: async () => voices,
      speak: (message, options) => spoken.push({ message, options }),
    },
  });

  speech.setSpeechVoice('english', 'samsung-en');
  await speech.speak('Hello', 'english');
  assert.equal(spoken.at(-1).options.voice, 'samsung-en');

  voices = [voices[0]];
  await speech.speak('Hello again', 'english');
  assert.equal(spoken.at(-1).options.voice, 'system-en');
});

test('local audio duration limit stops recording, playback conflicts are guarded and timers clean up', async () => {
  const timers = new Map(); let timerId = 0, stopped = 0, played = 0;
  const recorder = { isRecording: true, uri: 'local-only', stop: async () => { stopped++; recorder.isRecording = false; } };
  const recorderState = { isRecording: true, durationMillis: 119000 };
  const player = { replace() {}, pause() {}, play() { played++; }, seekTo: async () => {} };
  const runtime = { mountedRef: { current: true }, operationRef: { current: false }, generationRef: { current: 0 } };
  const screen = mount('hooks/useLocalAudio.ts', 'useLocalAudio', {
    'react-native': { Alert: { alert() {} }, AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-audio': { AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: true }) }, useAudioRecorder: () => recorder, useAudioRecorderState: () => recorderState, useAudioPlayer: () => player, useAudioPlayerStatus: () => ({ playing: false }), RecordingPresets: {}, setAudioModeAsync: async () => {} },
    '../services/speechService': { stopSpeaking: async () => {} }, '../constants/copy': copy,
  }, [runtime, 'English'], { setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; }, clearTimeout: id => timers.delete(id) });
  assert.equal([...timers.values()][0].delay, 1000);
  await screen.current.startRecording(); assert.equal(stopped, 0);
  [...timers.values()][0].fn(); await screen.flush(); assert.equal(stopped, 1); assert.equal(screen.current.recordingUri, 'local-only');
  recorder.isRecording = true; await screen.current.togglePlayback(); assert.equal(played, 0);
  recorder.isRecording = false; await screen.current.togglePlayback(); assert.equal(played, 1);
  screen.unmount(); assert.equal(timers.size, 0);
});

test('local voice permission denial is announced and never starts the recorder', async () => {
  let starts = 0;
  const recorder = { isRecording: false, prepareToRecordAsync: async () => {}, record() { starts++; this.isRecording = true; }, stop: async () => {} };
  const screen = mount('hooks/useLocalAudio.ts', 'useLocalAudio', {
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-audio': {
      AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: false }), requestRecordingPermissionsAsync: async () => ({ granted: false }) },
      useAudioRecorder: () => recorder, useAudioRecorderState: () => ({ isRecording: recorder.isRecording, durationMillis: 0 }),
      useAudioPlayer: () => ({ pause() {}, play() {}, replace() {}, seekTo: async () => {} }), useAudioPlayerStatus: () => ({ playing: false }),
      RecordingPresets: {}, setAudioModeAsync: async () => {},
    },
    '../services/speechService': { stopSpeaking: async () => {} },
  }, [{ mountedRef: { current: true }, operationRef: { current: false }, generationRef: { current: 0 } }, 'English']);
  await screen.flush();
  await screen.current.startRecording();
  screen.render();
  assert.equal(screen.current.voiceState, 'error');
  assert.equal(screen.current.audioError, 'permissionDenied');
  assert.equal(screen.current.micPermission, false);
  assert.equal(starts, 0);
  assert.equal(screen.current.recordingBusy, false);
  screen.unmount();
});

test('local recording starts once, finalizes locally, and cancellation releases an active recording', async () => {
  let starts = 0, stops = 0;
  const recorder = {
    isRecording: false, uri: 'file://local-only',
    async prepareToRecordAsync() {},
    record() { starts++; this.isRecording = true; },
    async stop() { stops++; this.isRecording = false; },
  };
  const modes = [];
  const screen = mount('hooks/useLocalAudio.ts', 'useLocalAudio', {
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-audio': {
      AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: true }) },
      useAudioRecorder: () => recorder, useAudioRecorderState: () => ({ isRecording: recorder.isRecording, durationMillis: 1250 }),
      useAudioPlayer: () => ({ pause() {}, play() {}, replace() {}, seekTo: async () => {} }), useAudioPlayerStatus: () => ({ playing: false }),
      RecordingPresets: {}, setAudioModeAsync: async mode => modes.push(mode),
    },
    '../services/speechService': { stopSpeaking: async () => {} },
  }, [{ mountedRef: { current: true }, operationRef: { current: false }, generationRef: { current: 0 } }, 'English']);
  await screen.flush();
  await Promise.all([screen.current.startRecording(), screen.current.startRecording()]);
  screen.render();
  assert.equal(starts, 1);
  assert.equal(screen.current.voiceState, 'listening');
  await screen.current.stopRecording();
  screen.render();
  assert.equal(screen.current.voiceState, 'completed');
  assert.equal(screen.current.recordingUri, 'file://local-only');
  assert.equal(modes.at(-1).allowsRecording, false);

  await screen.current.startRecording();
  await screen.current.cancelRecording();
  screen.render();
  assert.equal(starts, 2);
  assert.equal(stops, 2);
  assert.equal(screen.current.voiceState, 'cancelled');
  assert.equal(screen.current.recordingUri, null);
  assert.equal(screen.current.recordingBusy, false);
  screen.unmount();
});

test('recording start and stop failures restore audio mode and expose retryable errors', async () => {
  let failPrepare = true, failStop = false;
  const recorder = {
    isRecording: false,
    async prepareToRecordAsync() { if (failPrepare) throw new Error('device unavailable'); },
    record() { this.isRecording = true; },
    async stop() { this.isRecording = false; if (failStop) throw new Error('stop failed'); },
  };
  const modes = [];
  const screen = mount('hooks/useLocalAudio.ts', 'useLocalAudio', {
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-audio': {
      AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: true }) },
      useAudioRecorder: () => recorder, useAudioRecorderState: () => ({ isRecording: recorder.isRecording, durationMillis: 0 }),
      useAudioPlayer: () => ({ pause() {}, play() {}, replace() {}, seekTo: async () => {} }), useAudioPlayerStatus: () => ({ playing: false }),
      RecordingPresets: {}, setAudioModeAsync: async mode => modes.push(mode),
    },
    '../services/speechService': { stopSpeaking: async () => {} },
  }, [{ mountedRef: { current: true }, operationRef: { current: false }, generationRef: { current: 0 } }, 'French']);
  await screen.flush();
  await screen.current.startRecording();
  screen.render();
  assert.equal(screen.current.audioError, 'recordingStartError');
  assert.equal(modes.at(-1).allowsRecording, false);
  assert.equal(screen.current.recordingBusy, false);

  failPrepare = false;
  await screen.current.startRecording();
  screen.render();
  failStop = true;
  await screen.current.stopRecording();
  screen.render();
  assert.equal(screen.current.voiceState, 'error');
  assert.equal(screen.current.audioError, 'recordingStopError');
  assert.equal(screen.current.recordingBusy, false);
  assert.equal(modes.at(-1).allowsRecording, false);
  assert.equal(screen.current.hasActiveAudio(), true);
  assert.equal(await screen.current.startRecording(), false);
  failStop = false;
  await screen.current.cancelRecording();
  assert.equal(screen.current.hasActiveAudio(), false);
  screen.unmount();
});

test('voice controls announce local completion, preserve drafts, and stop or replay speech accessibly', async () => {
  const actions = [];
  const t = copy.default.French;
  const context = {
    preferences: { getCloudConsent: () => false, language: 'French' },
    assistant: {
      speechStatus: 'speaking',
      isStarting: false,
      audio: {
        voiceState: 'completed', audioError: null, recorderState: { isRecording: false, durationMillis: 4200 },
        playerStatus: { playing: false }, recordingUri: 'file://local-only', recordingBusy: false, micPermission: true,
        pausePlayback() { actions.push('pauseClip'); },
        cancelRecording: async () => actions.push('cancel'),
        requestMicPermission: async () => true, startRecording: async () => {}, stopRecording: async () => {},
        togglePlayback: async () => {}, stopPlayback: () => actions.push('stopClip'),
      },
    },
    questions: {
      loaded: true, items: [{ id: 'draft', text: 'Question locale', createdAt: '2026-11-14T10:00:00Z' }],
      busy: false, text: '', setText() {}, save() {}, clear() {}, editingId: null, edit() {}, cancelEdit() {}, remove: async () => {},
    },
  };
  const submissions = [];
  Object.assign(context.assistant, {
    activeSession: { session_id: 'current' },
    askingVisualQuestion: false,
    transcriptionText: 'Quel texte vois-tu ?',
    submitVisualQuestion: async (...args) => submissions.push(args),
  });
  let closed = 0, replayed = 0, spokenStopped = 0;
  const screen = mount('components/LocalTools.tsx', 'default', {
    'react-native': {
      ...natives, Modal: 'Modal', TextInput: 'TextInput', AccessibilityInfo: {}, Animated: {},
      Linking: { openSettings: async () => {} }, Platform: { OS: 'android' },
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '../state/AssistantProvider': { useWalklin: () => context },
    './ui': ui, '../constants/copy': copy, '../constants/colors': colors,
    '../services/speechService': { replayLastSpeech: async () => { replayed++; }, stopSpeaking: async () => { spokenStopped++; } },
  }, [{ visible: true, onClose: () => closed++ }]);
  function nodes(node) { return !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]; }
  let all = nodes(screen.current);
  const text = all.filter(node => node.type === 'Text').map(node => node.props.children).flat().join(' ');
  assert.match(text, /Enregistrement sauvegardé/);
  assert.ok(all.some(node => node.type === ui.Notice && node.props.text === t.recordingReady));
  assert.match(text, /Question locale/);
  const ask = all.find(node => node.type === ui.Button && node.props.label === t.askVisualQuestion);
  assert.equal(ask.props.disabled, false);
  ask.props.onPress();
  await screen.flush();
  assert.deepEqual(submissions, [['Quel texte vois-tu ?', false]]);
  const replay = all.find(node => node.type === ui.Button && node.props.label === t.replaySpeech);
  const stop = all.find(node => node.type === ui.Button && node.props.label === t.stopSpeech);
  assert.ok(replay && stop);
  replay.props.onPress(); stop.props.onPress(); await screen.flush();
  assert.equal(replayed, 1); assert.equal(spokenStopped, 1); assert.deepEqual(actions, ['pauseClip']);
  context.assistant.audio.voiceState = 'listening'; screen.render();
  all = nodes(screen.current);
  const cancel = all.find(node => node.type === ui.Button && node.props.label === t.cancelRecording);
  assert.ok(cancel); cancel.props.onPress(); await screen.flush();
  assert.equal(actions.at(-1), 'cancel');
  const close = all.find(node => node.type === ui.Button && node.props.label === t.close);
  close.props.onPress(); await screen.flush();
  assert.equal(closed, 1); assert.equal(spokenStopped, 2); assert.equal(actions.at(-1), 'pauseClip');
  screen.unmount();
});

test('long speech is bounded by native limits, uses one voice and cancels remaining chunks', async () => {
  const spoken = [], statuses = [];
  const speech = load('services/speechService.ts', { 'expo-speech': {
    maxSpeechInputLength: 12, stop: async () => {}, getAvailableVoicesAsync: async () => [{ language: 'fr-FR', identifier: 'fr' }],
    speak: (text, options) => spoken.push({ text, options }),
  } });
  speech.subscribeSpeech(status => statuses.push(status));
  const original = 'Bonjour tout le monde et bonne journee';
  await speech.speak(original, 'french'); assert.equal(spoken.length, 1);
  spoken[0].options.onDone(); assert.equal(spoken.length, 2);
  await speech.stopSpeaking(); spoken[1].options.onDone(); assert.equal(spoken.length, 2);
  assert.equal(statuses.at(-1), 'idle');
  await speech.replayLastSpeech(); assert.equal(spoken[2].text, spoken[0].text);
  for (let i = 2; i < spoken.length; i++) spoken[i].options.onDone();
  assert.ok(spoken.every(chunk => chunk.text.length <= 12 && chunk.options.voice === 'fr'));
  assert.equal(spoken.slice(2).map(chunk => chunk.text).join(' '), original);
  assert.equal(statuses.at(-1), 'idle');
  const unicode = speech.speechChunks('ab😀cd😀ef', 3);
  assert.equal(unicode.join(''), 'ab😀cd😀ef'); assert.ok(unicode.every(chunk => chunk.length <= 3));
});

test('a late Stop speech completion never marks a newer utterance idle', async () => {
  let finish, stops = 0; const statuses = [], spoken = [];
  const speech = load('services/speechService.ts', { 'expo-speech': {
    stop: () => ++stops === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(),
    getAvailableVoicesAsync: async () => [{ language: 'en-US', identifier: 'en' }], speak: (_, options) => spoken.push(options),
  } });
  speech.subscribeSpeech(status => statuses.push(status)); const oldStop = speech.stopSpeaking();
  await speech.speak('Current text'); spoken[0].onStart(); finish(); await oldStop;
  assert.deepEqual(statuses, ['speaking']); await speech.stopSpeaking(); assert.equal(statuses.at(-1), 'idle');
});

test('operation presentation is inactive by default, bilingual and contains no backend operation', () => {
  const feedback = load('components/OperationFeedback.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { Text: 'Text', ActivityIndicator: 'ActivityIndicator' }, './ui': ui, '../constants/colors': colors,
  }).default;
  assert.equal(feedback({ status: 'idle', language: 'English', message: '' }), null);
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
  const actions = [];
  const failed = nodes(feedback({ status: 'failed', language: 'French', message: 'Test failure', onRetry: () => actions.push('retry') }));
  assert.ok(failed.some(node => node.type === ui.Notice && node.props.error));
  failed.find(node => node.type === ui.Button).props.onPress(); assert.deepEqual(actions, ['retry']);
  const text = 'Long frontend text '.repeat(1000);
  const completed = nodes(feedback({ status: 'completed', language: 'English', message: 'Test completion', text }));
  assert.ok(completed.some(node => node.type === 'Text' && node.props.selectable && node.props.children === text));
  const pending = nodes(feedback({ status: 'processing', language: 'French', message: 'Test progress', onCancel: () => actions.push('cancel') }));
  assert.ok(pending.some(node => node.type === 'ActivityIndicator')); pending.find(node => node.type === ui.Button).props.onPress();
  assert.deepEqual(actions, ['retry', 'cancel']);
});

test('health aborts background requests and ignores their late success after foreground restoration', async () => {
  const listeners = new Set(), requests = [], timers = new Map(); let nextTimer = 0;
  const screen = mount('hooks/useBackendHealth.ts', 'useBackendHealth', {
    'react-native': { AppState: { currentState: 'active', addEventListener: (_, callback) => { listeners.add(callback); return { remove: () => listeners.delete(callback) }; } } },
    '../services/walklinApi': { checkBackend: signal => new Promise(resolve => requests.push({ signal, resolve })) },
  }, [], { setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; }, clearTimeout: id => timers.delete(id) });
  listeners.forEach(fn => fn('background')); assert.equal(requests[0].signal.aborted, true);
  listeners.forEach(fn => fn('active')); requests[0].resolve({ status: 'ok' }); await screen.flush();
  assert.equal(screen.current.status, 'checking'); assert.equal(requests.length, 2);
  requests[1].resolve({ status: 'ok' }); await screen.flush(); assert.equal(screen.current.status, 'online');
  screen.unmount(); assert.equal(requests[1].signal.aborted, true); assert.equal(timers.size, 0);
});

test('native speech interruption and error prevent late completion from advancing queued text', async () => {
  const spoken = [], statuses = [];
  const speech = load('services/speechService.ts', { 'expo-speech': {
    maxSpeechInputLength: 8, stop: async () => {}, getAvailableVoicesAsync: async () => [{ language: 'en-US', identifier: 'en' }],
    speak: (text, options) => spoken.push(options),
  } });
  speech.subscribeSpeech(status => statuses.push(status));
  await speech.speak('First second third'); spoken[0].onStopped(); spoken[0].onDone();
  assert.equal(spoken.length, 1); assert.equal(statuses.at(-1), 'idle');
  await speech.speak('First second third'); spoken[1].onError(); spoken[1].onDone();
  assert.equal(spoken.length, 2); assert.equal(statuses.at(-1), 'error');
});

test('conversation speech waits for the final native callback and cancellation waits for native stop', async () => {
  const played = [];
  let stopping;
  const speech = load('services/speechService.ts', { 'expo-speech': {
    maxSpeechInputLength: 9,
    stop: () => stopping?.promise ?? Promise.resolve(),
    getAvailableVoicesAsync: async () => [{ language: 'en-US', identifier: 'test' }],
    speak: (_, options) => played.push(options),
  } });
  const signal = new AbortController();
  let result;
  const complete = speech.speakToCompletion('walklin test', 'english', signal.signal).then(value => { result = value; });
  await new Promise(resolve => setImmediate(resolve));
  played[0].onDone();
  assert.equal(result, undefined);
  assert.equal(speech.isSpeechActive(), true);
  played[1].onDone();
  await complete;
  assert.equal(result, true);
  assert.equal(speech.isSpeechActive(), false);

  await speech.replayLastSpeech();
  assert.equal(played.length, 2);
  const cancelled = speech.speakToCompletion('hello', 'english', signal.signal);
  await new Promise(resolve => setImmediate(resolve));
  stopping = Promise.withResolvers();
  signal.abort();
  assert.equal(speech.isSpeechActive(), true);
  stopping.resolve();
  assert.equal(await cancelled, false);
  assert.equal(speech.isSpeechActive(), false);
});
