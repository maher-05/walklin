import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../mobile/node_modules/typescript/lib/typescript.js';
import { resolveApiBaseUrl as mobileUrl } from '../mobile/src/services/apiConfig.ts';
import { resolveApiBaseUrl as webUrl, ApiError, errorFeedback, request } from '../web/src/services/api.ts';
import { createViewer } from '../web/src/services/viewer.ts';

// Transpile only for the test VM; native packages are injected test doubles.
function loadMobile(name, imports = {}, globals = {}) {
  const source = readFileSync(new URL(`../mobile/src/${name}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => {
    if (!(key in imports)) throw new Error(`Unexpected test import: ${key}`);
    return imports[key];
  }, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, process: { env: { EXPO_PUBLIC_API_BASE_URL: 'http://backend.test/api/v1' } }, ...globals });
  return exports;
}

test('client URLs reject credentials and missing API prefix; mobile requires explicit configuration', () => {
  assert.equal(mobileUrl(' http://backend.test:8000/api/v1/ '), 'http://backend.test:8000/api/v1');
  assert.equal(webUrl(), '/api/v1');
  assert.equal(webUrl('https://backend.test/api/v1/'), 'https://backend.test/api/v1');
  for (const value of ['ftp://host/api/v1', 'https://user:secret@host/api/v1', 'http://host', 'http://host/api/v1?token=secret']) {
    assert.throws(() => mobileUrl(value)); assert.throws(() => webUrl(value));
  }
  assert.throws(() => mobileUrl());
});

test('mobile pairing validates input without sending a request; lifecycle payloads preserve API contracts', async () => {
  const calls = [];
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      const data = url.endsWith('/exchange') ? { access_token: 'test-only', device_id: 'device' } : { session_id: 'session', type: 'answer', sdp: 'answer' };
      return { ok: true, text: async () => JSON.stringify(data) };
    },
  });
  await assert.rejects(api.pairMobile('bad')); assert.equal(calls.length, 0);
  const device = await api.pairMobile('123456');
  await api.createSession(device, 'fr');
  await api.sendWebRTCOffer('session', 'test-only', 'offer');
  await api.endSession('session', 'test-only');
  assert.equal(JSON.parse(calls[0].options.body).client_type, 'mobile');
  assert.deepEqual(JSON.parse(calls[1].options.body), { device_id: 'device', language: 'fr', source_type: 'phone' });
  assert.deepEqual(JSON.parse(calls[2].options.body), { session_id: 'session', role: 'publisher', type: 'offer', sdp: 'offer' });
  assert.equal(calls[3].options.method, 'POST');
  assert.equal(calls[3].options.headers.Authorization, 'Bearer test-only');
});

test('mobile API never exposes a validation response containing credentials', async () => {
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async () => ({ ok: false, status: 422, text: async () => '{"detail":"private-test-value"}' }),
  });
  await assert.rejects(api.pairMobile('123456'), error => error.status === 422 && !error.message.includes('private-test-value'));
});

test('web HTTP errors redact bodies and supply English/French authentication feedback', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('private-test-value', { status: 401 });
  try {
    await assert.rejects(request('/health', ''), error => error instanceof ApiError && !error.message.includes('private-test-value'));
    assert.match(errorFeedback(new ApiError(401), false), /expired/);
    assert.match(errorFeedback(new ApiError(401), true), /expir/);
  } finally { globalThis.fetch = original; }
});

class Peer extends EventTarget {
  connectionState = 'new'; iceGatheringState = 'complete'; localDescription = null;
  receivers = [{ track: { stop: () => { this.stopped = true; } } }];
  addTransceiver(kind, config) { assert.equal(kind, 'video'); assert.equal(config.direction, 'recvonly'); }
  getReceivers() { return this.receivers; }
  async createOffer() { return { type: 'offer', sdp: 'm=video' }; }
  async setLocalDescription(value) { this.localDescription = value; }
  async setRemoteDescription(value) { this.answer = value; }
  close() { this.connectionState = 'closed'; this.closed = true; }
  state(value) { this.connectionState = value; this.onconnectionstatechange?.(); }
}
function setup(apiOverride) {
  const peer = new Peer(); const calls = []; const states = []; const streams = [];
  const api = apiOverride ?? (async (path, token, options) => {
    calls.push({ path, token, options });
    return path.startsWith('/sessions/') ? { status: 'active' } : options.method === 'POST' ? { type: 'answer', sdp: 'answer', viewer_id: 'viewer' } : undefined;
  });
  const viewer = createViewer({ sessionId: 'session', token: 'test-only', peerFactory: () => peer, api, onState: value => states.push(value), onStream: value => streams.push(value) });
  return { peer, calls, states, streams, viewer };
}

test('viewer negotiates non-trickle video, receives tracks, and deletes its viewer exactly once', async () => {
  const { peer, calls, states, streams, viewer } = setup();
  await viewer.start();
  assert.deepEqual(JSON.parse(calls[1].options.body), { session_id: 'session', role: 'viewer', type: 'offer', sdp: 'm=video' });
  assert.deepEqual(peer.answer, { type: 'answer', sdp: 'answer' });
  assert.deepEqual(states, ['connecting']); // SDP negotiation alone must not report connected.
  peer.state('connected');
  peer.ontrack({ streams: ['stream'], track: {} });
  assert.deepEqual(streams, ['stream']); assert.deepEqual(states, ['connecting', 'connected']);
  viewer.close(); viewer.close();
  assert.equal(peer.closed, true); assert.equal(peer.stopped, true);
  assert.equal(calls.filter(call => call.options?.method === 'DELETE').length, 1);
});

test('viewer rejects expired authentication and ended sessions before allocating a peer', async () => {
  for (const api of [async () => { throw new ApiError(401); }, async () => ({ status: 'ended' })]) {
    const { peer, viewer } = setup(api);
    await assert.rejects(viewer.start(), error => error instanceof ApiError);
    assert.equal(peer.localDescription, null);
    viewer.close();
  }
});

test('viewer cancels ICE wait and removes listeners when closed during gathering', async () => {
  const { peer, viewer } = setup(); peer.iceGatheringState = 'gathering';
  const promise = viewer.start();
  await new Promise(resolve => setImmediate(resolve));
  viewer.close();
  await assert.rejects(promise, /cancelled/);
  assert.equal(peer.closed, true);
});

test('viewer deletes a late server answer after cancellation', async () => {
  let answer;
  const calls = [];
  const { viewer } = setup(async (path, token, options) => {
    if (path.startsWith('/sessions/')) return { status: 'active' };
    if (options.method === 'DELETE') { calls.push(path); return; }
    return new Promise(resolve => { answer = resolve; });
  });
  const promise = viewer.start();
  await new Promise(resolve => setImmediate(resolve));
  viewer.close(); answer({ type: 'answer', sdp: 'answer', viewer_id: 'late' });
  await promise;
  assert.equal(calls.length, 1);
});

test('failed peer closes resources; temporary disconnection can recover', async () => {
  const { viewer, peer, states } = setup(); await viewer.start();
  peer.state('connected'); peer.state('disconnected'); peer.state('connected');
  assert.equal(peer.closed, undefined);
  peer.state('failed');
  assert.equal(peer.closed, true);
  assert.deepEqual(states, ['connecting', 'connected', 'disconnected', 'connected', 'failed']);
});

test('TTS selects available French voices and cancellation prevents queued speech', async () => {
  const utterances = []; const statuses = []; let resolveVoices;
  const native = { stop: async () => {}, getAvailableVoicesAsync: async () => [{ language: 'fr-CA', identifier: 'available' }], speak: (text, options) => { utterances.push(options); options.onStart(); } };
  const speech = loadMobile('services/speechService.ts', { 'expo-speech': native });
  speech.subscribeSpeech(value => statuses.push(value));
  await speech.speak('Bonjour', 'french');
  assert.equal(utterances[0].voice, 'available'); assert.equal(statuses.at(-1), 'speaking');
  await speech.speak('Hello', 'english'); assert.equal(statuses.at(-1), 'unavailable');
  native.getAvailableVoicesAsync = () => new Promise(resolve => { resolveVoices = resolve; });
  const pending = speech.speak('Bonjour', 'french');
  await new Promise(resolve => setImmediate(resolve));
  await speech.stopSpeaking(); resolveVoices([{ language: 'fr-FR', identifier: 'late' }]);
  await pending; assert.equal(utterances.length, 1);
});

// Lightweight hook harness exercises the actual screen handlers. It does not
// emulate Android media APIs, visual layout, TalkBack, or React scheduling.
function mobileScreen(overrides = {}) {
  const slots = []; let index = 0; let effects = []; const cleanups = [];
  const react = {
    useState(initial) {
      const key = index++;
      if (!(key in slots)) slots[key] = typeof initial === 'function' ? initial() : initial;
      return [slots[key], value => { slots[key] = typeof value === 'function' ? value(slots[key]) : value; }];
    },
    useRef(value) { const key = index++; return slots[key] ??= { current: value }; },
    useEffect(effect, deps) {
      const key = index++;
      if (!slots[key] || deps.some((value, i) => value !== slots[key][i])) {
        slots[key] = deps;
        effects.push(() => { cleanups[key]?.(); cleanups[key] = effect(); });
      }
    },
  };
  const calls = { created: 0, ended: 0, stopped: 0, recorded: 0, alerts: [], speech: [] };
  const peer = { connectionState: 'new', close() { this.closed = true; } };
  const stream = { getTracks: () => [{ stop: () => { calls.stopped++; } }], toURL: () => 'stream' };
  const recorder = { isRecording: false, prepareToRecordAsync: async () => {}, record: () => { calls.recorded++; }, stop: async () => {} };
  const player = { pause() {}, replace() {}, play() {} };
  const api = {
    ApiError, checkBackend: async () => {}, pairMobile: async () => ({ access_token: 'test-only', device_id: 'device' }),
    createSession: async () => { calls.created++; return { session_id: 'session', started_at: new Date().toISOString() }; },
    endSession: async () => { calls.ended++; if (overrides.endSession) return overrides.endSession(); if (overrides.stopError) throw overrides.stopError; if (overrides.stopFails?.()) throw new Error('offline'); },
  };
  const animation = { start() {}, stop() {} };
  class Value { stopAnimation() {} setValue() {} }
  const natives = Object.fromEntries(['Text', 'View', 'Pressable', 'ScrollView', 'TextInput', 'Modal', 'StatusBar', 'KeyboardAvoidingView'].map(key => [key, key]));
  natives.AccessibilityInfo = { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) };
  Object.assign(natives, { Alert: { alert: (...args) => calls.alerts.push(args) }, Platform: { OS: 'android' }, StyleSheet: { create: value => value }, Animated: { Value, View: 'AnimatedView', timing: () => ({}), sequence: () => ({}), loop: () => animation }, AppState: { addEventListener: () => ({ remove() {} }) } });
  const screen = loadMobile('screens/DashboardScreen.tsx', {
    react, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    'react-native': natives,
    '@react-native-async-storage/async-storage': { default: { getItem: async () => null } },
    'expo-camera': { useCameraPermissions: () => [{ granted: overrides.cameraGranted !== false }, async () => ({ granted: overrides.cameraGranted !== false })] },
    'expo-audio': { AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: false }), requestRecordingPermissionsAsync: async () => ({ granted: overrides.micGranted !== false }) }, useAudioRecorder: () => recorder, useAudioRecorderState: () => ({ isRecording: false }), RecordingPresets: {}, setAudioModeAsync: async () => {}, useAudioPlayer: () => player, useAudioPlayerStatus: () => ({ playing: false }) },
    '../components/LinkedDashboards': { default: 'LinkedDashboards' },
    '../components/ActionCard': { default: 'ActionCard' }, '../components/StatusCard': { default: 'StatusCard' },
    '../constants/colors': loadMobile('constants/colors.ts'), '../constants/translations': loadMobile('constants/translations.ts'),
    '../services/speechService': { speak: async (...args) => { calls.speech.push(args); }, stopSpeaking: async () => {}, subscribeSpeech: () => () => {} },
    '../services/walklinApi': api,
    '../services/webrtcService': { captureCamera: overrides.capture ?? (async () => stream), createPublisherConnection: async () => peer, negotiatePublisher: async () => {} },
    'react-native-webrtc': { RTCView: 'RTCView' },
  }, { console: { log() {}, error() {} } }).default;
  let tree;
  function render(language = 'English', voiceFeedbackEnabled = false) {
    index = 0; effects = [];
    tree = screen({ selectedLanguage: language, voiceFeedbackEnabled, onOpenSettings() {} });
    for (const effect of effects) effect();
  }
  function find(predicate, node = tree) {
    if (!node) return;
    if (Array.isArray(node)) { for (const child of node) { const found = find(predicate, child); if (found) return found; } return; }
    if (typeof node !== 'object') return;
    if (predicate(node)) return node;
    return find(predicate, node.props?.children ?? null);
  }
  const button = label => find(node => node.type === 'Pressable' && node.props.accessibilityLabel === label)?.props;
  async function pair() {
    render(); await new Promise(resolve => setImmediate(resolve)); render();
    const input = find(node => node.type === 'TextInput' && node.props.maxLength === 6);
    input.props.onChangeText('123456'); render();
    const submit = find(node => node.type === 'Pressable' && node.props.onPress?.name === 'handlePairDevice');
    await submit.props.onPress(); render();
  }
  return { calls, peer, stream, render, button, pair, find, unmount: () => cleanups.forEach(cleanup => cleanup?.()) };
}

test('mobile Start lock prevents duplicate sessions and Stop releases tracks and ends the session', async () => {
  const screen = mobileScreen(); await screen.pair();
  const start = screen.button('Start assistant').onPress;
  await Promise.all([start(), start()]);
  assert.equal(screen.calls.created, 1);
  screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
  await screen.button('Stop assistant').onPress();
  assert.equal(screen.calls.ended, 1); assert.equal(screen.calls.stopped, 1);
  screen.unmount();
});

test('mobile denied camera creates no session; denied microphone starts no recording', async () => {
  const screen = mobileScreen({ cameraGranted: false, micGranted: false }); await screen.pair();
  await screen.button('Start assistant').onPress();
  await screen.button('Start recording').onPress();
  assert.equal(screen.calls.created, 0); assert.equal(screen.calls.recorded, 0);
  assert.ok(screen.calls.alerts.length >= 2); screen.unmount();
});

test('mobile failed Stop retains the session for retry without creating another', async () => {
  let fail = true;
  const screen = mobileScreen({ stopFails: () => fail }); await screen.pair();
  await screen.button('Start assistant').onPress();
  screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
  await screen.button('Stop assistant').onPress(); screen.render();
  fail = false;
  await screen.button('Stop assistant').onPress();
  assert.equal(screen.calls.created, 1); assert.equal(screen.calls.ended, 2);
  screen.unmount();
});

test('mobile Stop 401 releases media, explains unconfirmed cleanup, and allows pairing again', async () => {
  const screen = mobileScreen({ stopError: new ApiError(401) });
  try {
    await screen.pair(); await screen.button('Start assistant').onPress();
    screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
    await screen.button('Stop assistant').onPress(); screen.render();
    assert.ok(screen.button('Start assistant')); assert.equal(screen.button('Stop assistant'), undefined);
    assert.equal(screen.peer.closed, true); assert.equal(screen.calls.stopped, 1);
    const notice = screen.find(node => node.type === 'Text' && node.props.accessibilityRole === 'alert');
    assert.match(JSON.stringify(notice.props.children), /remote session cleanup could not be confirmed/);
    await screen.button('Start assistant').onPress(); screen.render();
    assert.ok(screen.find(node => node.type === 'Modal' && node.props.visible === true));
    assert.equal(screen.calls.created, 1); assert.equal(screen.calls.ended, 1);
    await screen.pair(); assert.equal(screen.find(node => node.type === 'Text' && node.props.accessibilityRole === 'alert'), undefined);
  } finally { screen.unmount(); }
});

test('mobile connection announcements use current voice setting without replacing the peer', async () => {
  const screen = mobileScreen();
  try {
    await screen.pair(); screen.render('English', true); await screen.button('Start assistant').onPress();
    const callback = screen.peer.onconnectionstatechange;
    screen.render('English', false);
    screen.peer.connectionState = 'connected'; callback(); screen.render('English', false);
    assert.equal(screen.calls.speech.length, 0); assert.equal(screen.peer.onconnectionstatechange, callback);
    screen.render('French', true); callback(); screen.render('French', true);
    assert.deepEqual(Array.from(screen.calls.speech.at(-1)), ['Diffusion Walklin connectée.', 'french']);
    assert.equal(screen.calls.created, 1); assert.equal(screen.peer.closed, undefined);
    await screen.button('Arrêter l’assistant').onPress();
  } finally { screen.unmount(); }
});

test('mobile pending Stop announcement also respects voice preferences changed during the request', async () => {
  let finish;
  const screen = mobileScreen({ endSession: () => new Promise(resolve => { finish = resolve; }) });
  try {
    await screen.pair(); screen.render('English', true); await screen.button('Start assistant').onPress();
    screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render('English', true);
    const announcements = screen.calls.speech.length;
    const stopping = screen.button('Stop assistant').onPress(); await new Promise(resolve => setImmediate(resolve));
    screen.render('French', false); finish(); await stopping;
    assert.equal(screen.calls.speech.length, announcements);
  } finally { screen.unmount(); }
});

test('mobile unmount during camera capture stops a late stream and ends the backend session', async () => {
  let resolveCapture;
  const screen = mobileScreen({ capture: () => new Promise(resolve => { resolveCapture = resolve; }) });
  await screen.pair(); const starting = screen.button('Start assistant').onPress();
  await new Promise(resolve => setImmediate(resolve));
  screen.unmount(); resolveCapture(screen.stream); await starting;
  assert.equal(screen.calls.ended, 1); assert.equal(screen.calls.stopped, 1);
});

test('mobile language switch updates the accessible Start label', () => {
  const screen = mobileScreen(); screen.render('French');
  assert.ok(screen.button('Démarrer l’assistant'));
  screen.unmount();
});

test('mobile publisher signals gathered SDP and applies a valid answer', async () => {
  const peer = new Peer(); const offers = [];
  class Description { constructor(value) { Object.assign(this, value); } }
  const service = loadMobile('services/webrtcService.ts', {
    'react-native-webrtc': { RTCSessionDescription: Description },
    './walklinApi': { sendWebRTCOffer: async (...args) => { offers.push(args); return { type: 'answer', sdp: 'backend-answer' }; } },
  });
  await service.negotiatePublisher(peer, 'session', 'test-only');
  assert.deepEqual(Array.from(offers[0]), ['session', 'test-only', 'm=video']);
  assert.equal(peer.answer.sdp, 'backend-answer');
});

test('mobile publisher closes an ICE wait without sending a late offer', async () => {
  const peer = new Peer(); peer.iceGatheringState = 'gathering'; let signaled = false;
  const service = loadMobile('services/webrtcService.ts', {
    'react-native-webrtc': {},
    './walklinApi': { sendWebRTCOffer: async () => { signaled = true; } },
  });
  const negotiating = service.negotiatePublisher(peer, 'session', 'test-only');
  await new Promise(resolve => setImmediate(resolve));
  peer.connectionState = 'closed'; peer.dispatchEvent(new Event('connectionstatechange'));
  await assert.rejects(negotiating, /closed during ICE/);
  assert.equal(signaled, false);
});
