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
  const wakeGuard = { releaseWakeAudio: async () => true };
  imports = { './wakeAudioGuard': wakeGuard, '../services/wakeAudioGuard': wakeGuard, ...imports };
  const resolvedImports = { ...imports };
  resolvedImports['../services/memoryIdentity'] ??= { getOrRegisterMemoryIdentity: async () => ({ ownerId: 'memory-owner', secret: 'test-memory-secret' }) };
  if (name === 'services/walklinApi.ts') {
    const lifetime = new AbortController();
    resolvedImports['expo/fetch'] = { fetch: globals.fetch };
    resolvedImports['./apiConfig'] = {
      resolveApiBaseUrl: mobileUrl,
      backendConnection: {
        getUrl: () => mobileUrl((globals.process ?? { env: { EXPO_PUBLIC_API_BASE_URL: 'http://192.168.1.25/api/v1' } }).env.EXPO_PUBLIC_API_BASE_URL),
        beginRequest: () => ({ signal: lifetime.signal, finish() {} }),
        getSignal: () => lifetime.signal,
        authorize: () => true,
      },
    };
  }
  if (!('expo-file-system' in resolvedImports)) {
    resolvedImports['expo-file-system'] = { File: class { constructor(uri) { this.uri = uri; this.name = uri.split('/').at(-1); this.exists = true; this.size = 1; } } };
  }
  vm.runInNewContext(code, { exports, require: key => {
    if (!(key in resolvedImports)) throw new Error(`Unexpected test import: ${key}`);
    return resolvedImports[key];
  }, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, process: { env: { EXPO_PUBLIC_API_BASE_URL: 'http://backend.test/api/v1' } }, ...globals });
  return exports;
}

test('client URLs reject credentials and missing API prefix; mobile requires explicit configuration', () => {
  assert.equal(mobileUrl(' http://192.168.1.25:8000/api/v1/ '), 'http://192.168.1.25:8000/api/v1');
  assert.equal(webUrl(), '/api/v1');
  assert.equal(webUrl('https://backend.test/api/v1/'), 'https://backend.test/api/v1');
  for (const value of ['ftp://host/api/v1', 'https://user:secret@host/api/v1', 'http://host', 'http://host/api/v1?token=secret']) {
    assert.throws(() => mobileUrl(value)); assert.throws(() => webUrl(value));
  }
  assert.throws(() => mobileUrl());
});

test('mobile auto-enrollment sends no bearer and only the device name; lifecycle payloads preserve API contracts', async () => {
  const calls = [];
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      const data = url.endsWith('/auto-enroll') ? { access_token: 'test-only', device_id: 'device', token_type: 'bearer', expires_in_seconds: 28800 } : { session_id: 'session', type: 'answer', sdp: 'answer' };
      return { ok: true, status: url.endsWith('/auto-enroll') ? 201 : 200, text: async () => JSON.stringify(data) };
    },
  });
  const device = await api.autoEnrollMobile();
  await api.createSession(device, 'fr');
  await api.sendWebRTCOffer('session', 'test-only', 'offer');
  await api.endSession('session', 'test-only');
  assert.deepEqual(JSON.parse(calls[0].options.body), { device_name: 'Walklin Android Phone' });
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[1].options.body), { device_id: 'device', language: 'fr', source_type: 'phone' });
  assert.deepEqual(JSON.parse(calls[2].options.body), { session_id: 'session', role: 'publisher', type: 'offer', sdp: 'offer' });
  assert.equal(calls[3].options.method, 'POST');
  assert.equal(calls[3].options.headers.Authorization, 'Bearer test-only');
});

test('mobile API never exposes a validation response containing credentials', async () => {
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async () => ({ ok: false, status: 422, text: async () => '{"detail":"private-test-value"}' }),
  });
  await assert.rejects(api.autoEnrollMobile(), error => error.status === 422 && !error.message.includes('private-test-value'));
});

test('mobile AI client uploads native audio as multipart and forwards per-request visual consent', async () => {
  const calls = [];
  class FileDouble {
    constructor(uri) { this.uri = uri; this.name = uri.split('/').at(-1); this.exists = !uri.includes('missing'); this.size = uri.includes('empty') ? 0 : 42; this.type = 'audio/mp4'; }
  }
  class FormDataDouble {
    entries = [];
    append(name, value, filename) { this.entries.push([name, value, filename]); }
  }
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl }, 'expo-file-system': { File: FileDouble } }, {
    FormData: FormDataDouble,
    fetch: async (url, options) => {
      calls.push({ url, options });
      const requestBody = typeof options.body === 'string' ? JSON.parse(options.body) : null;
      const body = url.includes('/transcribe')
        ? { request_id: 'r', session_id: 's', text: 'bonjour', language: 'fr', model: 'whisper', processing_ms: 10, status: 'completed' }
        : { request_id: 'r', session_id: 's', source_frame_captured_at: new Date().toISOString(), answer: 'A real answer', language: 'fr', provider: requestBody?.cloud_consent ? 'gemini' : 'local_yolo', model: 'model', processing_ms: 10, limitation: null, cloud_used: requestBody?.cloud_consent === true };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    },
  });
  const localResult = await api.askVisualQuestion('s', 'token', 'Question', false);
  assert.equal(localResult.cloud_used, false);
  assert.deepEqual(JSON.parse(calls[0].options.body), { question: 'Question', cloud_consent: false });
  const transcription = await api.transcribeAudio('s', 'token', 'file:///recording.m4a');
  assert.equal(transcription.language, 'fr');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer token');
  assert.equal(calls[1].options.headers['Content-Type'], undefined);
  const upload = calls[1].options.body.entries[0][1];
  assert.ok(upload instanceof FileDouble);
  assert.equal(calls[1].options.body.entries[0][2], 'walklin-recording.m4a');
  await assert.rejects(api.transcribeAudio('s', 'token', 'file:///missing.m4a'), /missing or empty/);
  await api.transcribeAudio('s', 'token', 'file:///recording.webm');
  assert.equal(calls[2].options.body.entries[0][2], 'walklin-recording.webm');
  await assert.rejects(api.transcribeAudio('s', 'token', 'file:///empty.ogg'), /missing or empty/);
  const answer = await api.askVisualQuestion('s', 'token', 'Question', true);
  assert.equal(answer.provider, 'gemini');
  assert.deepEqual(JSON.parse(calls[3].options.body), { question: 'Question', cloud_consent: true });
});

test('auto-enrollment rejects malformed or already-expired credentials and sends no bearer', async () => {
  const valid = { access_token: 'private-test', device_id: 'phone', token_type: 'bearer', expires_in_seconds: 60 };
  let reply;
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async (_, options) => {
      assert.equal(options.headers.Authorization, undefined);
      return new Response(JSON.stringify(reply), { status: 201 });
    },
  });
  for (reply of [{ ...valid, expires_in_seconds: 0 }, { ...valid, device_id: '' }, { ...valid, token_type: 'other' }]) {
    await assert.rejects(api.autoEnrollMobile(), /Invalid mobile enrollment/);
  }
  reply = valid;
  assert.equal((await api.autoEnrollMobile()).device_id, 'phone');
});

function mobileAi(fetch, FormData = globalThis.FormData, timers = {}, File = class {}, diagnostics) {
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, { fetch, FormData, ...timers });
  const ai = loadMobile('services/aiApi.ts', {
    './walklinApi': api, 'expo/fetch': { fetch }, 'expo-file-system': { File },
  }, { FormData, ...(diagnostics && { __DEV__: true, console: { info: (...args) => diagnostics.push(args) } }) });
  return { ...api, ...ai };
}

test('mobile AI submits owner-authenticated OCR, objects and the unified question contract', async () => {
  const calls = [];
  const client = mobileAi(async (url, options) => {
    calls.push({ url, ...options });
    const result = { session_id: 'session/one', request_id: 'request', language: 'fr', text: 'Bonjour',
      detections: [{ label: 'cup', confidence: 0.8 }], answer: 'Une tasse.', cloud_used: true, question: options.body && JSON.parse(options.body).question, capability: 'object_detection', provider: 'local', uncertainty: '', processing_ms: 1, source_frame_captured_at: new Date().toISOString() };
    return new Response(JSON.stringify(result));
  });
  const signal = new AbortController().signal;
  const send = action => client.requestAi('session/one', 'owner', action, signal);
  assert.equal((await send({ kind: 'ocr' })).text, 'Bonjour');
  assert.equal((await send({ kind: 'objects' })).detections[0].confidence, 0.8);
  assert.equal((await send({ kind: 'visual-questions', cloudConsent: false, question: '  Décris les objets. ' })).language, 'fr');
  assert.equal((await send({ kind: 'visual-questions', question: 'Que vois-tu ?', cloudConsent: true })).cloudUsed, true);
  assert.deepEqual(calls.map(call => call.url), ['ocr', 'objects', 'ask', 'ask']
    .map(path => `http://192.168.1.25/api/v1/sessions/session%2Fone/${path}`));
  assert.ok(calls.every(call => call.method === 'POST' && call.headers.Authorization === 'Bearer owner'));
  assert.equal(calls[0].body, undefined);
  assert.deepEqual(JSON.parse(calls[2].body), { question: 'Décris les objets.', cloud_consent: false });
  assert.deepEqual(JSON.parse(calls[3].body), { question: 'Que vois-tu ?', cloud_consent: true });
  assert.equal(client.validQuestion('😀'.repeat(300)), true);
  await assert.rejects(send({ kind: 'visual-questions', cloudConsent: false, question: '😀'.repeat(301) }), /characters/);
  assert.equal(calls.length, 4);
});

test('mobile transcription serializes M4A with the Expo SDK 58 multipart encoder', async () => {
  const { convertFormDataAsync } = loadMobile('../node_modules/expo/src/winter/fetch/convertFormData.ts', {
    '../../utils/blobUtils': {},
  }, { Blob, TextEncoder });
  class NativeFormData {
    parts = [];
    append(key, value) { this.parts.push([key, value]); }
    entries() { return this.parts.values(); }
  }
  const oldForm = new NativeFormData();
  oldForm.append('audio', { uri: 'file:///local/test.m4a', name: 'recording.m4a', type: 'audio/mp4' });
  await assert.rejects(convertFormDataAsync(oldForm, 'test-boundary'), /Unsupported FormDataPart implementation/);

  const calls = [], diagnostics = [];
  let exists = true, readFails = false;
  const client = mobileAi(async (url, options) => {
    const { body, boundary } = await convertFormDataAsync(options.body, 'test-boundary');
    calls.push({ url, options, body, boundary });
    return new Response(JSON.stringify({ session_id: 's', request_id: 'r', text: '', language: 'en', status: 'no_speech' }));
  }, NativeFormData, {}, class {
    constructor(uri) { assert.equal(uri, 'file:///local/test.m4a'); }
    get exists() { return exists; }
    size = 3;
    async bytes() {
      if (readFails) throw new Error('file:///local/test.m4a');
      return new Uint8Array([0, 1, 2]);
    }
  }, diagnostics);
  const send = uri => client.requestAi('s', 'owner', { kind: 'transcribe', uri }, new AbortController().signal);
  assert.equal((await send('file:///local/test.m4a')).text, '');
  const [call] = calls;
  assert.equal(call.url, 'http://192.168.1.25/api/v1/sessions/s/transcribe');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers.Authorization, 'Bearer owner');
  assert.equal(call.options.headers['Content-Type'], undefined);
  assert.equal(Buffer.from(call.body).toString('latin1'),
    `--${call.boundary}\r\ncontent-disposition: form-data; name="audio"; filename="recording.m4a"\r\ncontent-type: audio/mp4\r\n\r\n\x00\x01\x02\r\n--${call.boundary}--\r\n`);
  await assert.rejects(send('https://example.test/remote.m4a'), client.RecordingUnavailableError);
  readFails = true;
  await assert.rejects(send('file:///local/test.m4a'), client.RecordingUnavailableError);
  exists = false;
  await assert.rejects(send('file:///local/test.m4a'), client.RecordingUnavailableError);
  assert.equal(calls.length, 1);
  assert.deepEqual(diagnostics.map(([, stage]) => stage), [
    'preparing-upload', 'recording-read', 'http-response',
    'preparing-upload', 'recording-read-failed', 'recording-missing-or-empty',
  ]);
  assert.doesNotMatch(JSON.stringify(diagnostics), /owner|test\.m4a/);
});

test('mobile AI rejects stale session results and maps only known safe backend details', async () => {
  const responses = [
    new Response(JSON.stringify({ session_id: 'other', request_id: 'r', text: 'wrong session', language: 'en' })),
    new Response('{"detail":"Session ended while OCR was processing"}', { status: 409 }),
    new Response('{"detail":"private-text"}', { status: 502 }),
  ];
  const client = mobileAi(async () => responses.shift());
  const send = () => client.requestAi('s', 'owner', { kind: 'ocr' }, new AbortController().signal);
  await assert.rejects(send(), /Invalid AI response/);
  await assert.rejects(send(), error => error.status === 409 && error.code === 'session_ended');
  await assert.rejects(send(), error => error.status === 502 && !error.message.includes('private-text'));
});

test('mobile AI distinguishes timeout from user cancellation and allows a fresh request', async () => {
  let deadline;
  let delay;
  const client = mobileAi(async (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', reject, { once: true });
  }), FormData, { setTimeout(callback, ms) { deadline = callback; delay = ms; }, clearTimeout() {} });
  const controller = new AbortController();
  const send = signal => client.requestAi('s', 'owner', { kind: 'visual-questions', question: 'Describe.', cloudConsent: false }, signal);
  const first = send(controller.signal);
  assert.equal(delay, 70000);
  controller.abort();
  await assert.rejects(first, client.RequestCancelledError);
  const second = send(new AbortController().signal);
  deadline();
  await assert.rejects(second, client.RequestTimeoutError);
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

test('existing TTS waits for wake microphone release before starting native playback', async () => {
  const release = Promise.withResolvers();
  const spoken = [];
  const speech = loadMobile('services/speechService.ts', {
    './wakeAudioGuard': { releaseWakeAudio: () => release.promise },
    'expo-speech': {
      stop: async () => {},
      getAvailableVoicesAsync: async () => [{ language: 'en-US', identifier: 'en' }],
      speak: (_, options) => spoken.push(options),
    },
  });
  const pending = speech.speak('Test answer');
  assert.equal(speech.isSpeechActive(), true);
  assert.deepEqual(spoken, []);
  release.resolve(true);
  await pending;
  assert.equal(spoken.length, 1);
  assert.equal(speech.isSpeechActive(), true);
  spoken[0].onDone();
  assert.equal(speech.isSpeechActive(), false);
});

test('transient OCR speech does not leave recognized text in local replay', async () => {
  const utterances = [];
  const speech = loadMobile('services/speechService.ts', { 'expo-speech': {
    stop: async () => {},
    getAvailableVoicesAsync: async () => [{ language: 'en-US', identifier: 'en' }],
    speak: text => utterances.push(text),
  } });
  await speech.speak('Saved');
  await speech.speak('Private camera text', 'english', { remember: false });
  await speech.replayLastSpeech();
  assert.deepEqual(utterances, ['Saved', 'Private camera text', 'Saved']);
});

// Exercise the extracted root-owned controller and actual audio hook with native doubles.
function mobileScreen(overrides = {}) {
  const slots = []; let index = 0; let effects = []; const cleanups = [];
  const react = {
    useState(initial) { const key = index++; if (!(key in slots)) slots[key] = typeof initial === 'function' ? initial() : initial; return [slots[key], value => { slots[key] = typeof value === 'function' ? value(slots[key]) : value; }]; },
    useCallback(fn, deps) { const i = index++; if (!slots[i] || deps.some((value, n) => value !== slots[i].deps[n])) slots[i] = { fn, deps }; return slots[i].fn; },
    useRef(value) { const key = index++; return slots[key] ??= { current: value }; },
    useEffect(effect, deps) { const key = index++; if (!slots[key] || deps.some((value, i) => value !== slots[key][i])) { slots[key] = deps; effects.push(() => { cleanups[key]?.(); cleanups[key] = effect(); }); } },
  };
  const calls = { paired: 0, created: 0, ended: 0, stopped: 0, recorded: 0, memoryRegistrations: [], alerts: [], speech: [] };
  const peer = { connectionState: 'new', close() { this.closed = true; } };
  const stream = { getTracks: () => [{ stop: () => { calls.stopped++; } }], toURL: () => 'stream' };
  const recorder = overrides.recorder ?? {
    isRecording: false, prepareToRecordAsync: async () => {},
    record() { calls.recorded++; this.isRecording = true; },
    async stop() { this.isRecording = false; },
  };
  const player = { pause() {}, replace() {}, play() {} };
  const api = {
    ApiError, checkBackend: async () => ({ status: 'ok' }),
    registerMemoryIdentity: async (token, memory_secret, memory_owner_id) => {
      calls.memoryRegistrations.push({ token, memory_secret, memory_owner_id });
      if (overrides.registerMemoryIdentity) return overrides.registerMemoryIdentity(token, memory_secret, memory_owner_id);
      return { memory_owner_id: memory_owner_id ?? `memory-${memory_secret.slice(0, 8)}` };
    },
    autoEnrollMobile: async (...args) => { calls.paired++; if (overrides.autoEnrollMobile) return overrides.autoEnrollMobile(...args); return { access_token: 'test-only', device_id: 'device', expires_in_seconds: 28800 }; },
    createSession: async () => { calls.created++; if (overrides.createSession) return overrides.createSession(); return { session_id: 'session', started_at: new Date().toISOString() }; },
    endSession: async () => { calls.ended++; if (overrides.endSession) return overrides.endSession(); if (overrides.stopError) throw overrides.stopError; if (overrides.stopFails?.()) throw new Error('offline'); },
  };
  const appListeners = new Set();
  const natives = { Alert: { alert: (...args) => calls.alerts.push(args) }, AppState: { addEventListener: (event, listener) => { appListeners.add(listener); return { remove: () => appListeners.delete(listener) }; } } };
  const audio = { AudioModule: { getRecordingPermissionsAsync: async () => ({ granted: false }), requestRecordingPermissionsAsync: async () => ({ granted: overrides.micGranted !== false }) }, useAudioRecorder: () => recorder, useAudioRecorderState: () => ({ isRecording: recorder.isRecording, durationMillis: 0 }), RecordingPresets: {}, setAudioModeAsync: async () => {}, useAudioPlayer: () => player, useAudioPlayerStatus: () => ({ playing: false }) };
  const speech = { speak: async (...args) => { calls.speech.push(args); }, stopSpeaking: overrides.stopSpeaking ?? (async () => {}), subscribeSpeech: () => () => {} };
  const copy = loadMobile('constants/copy.ts');
  const localAudio = loadMobile('hooks/useLocalAudio.ts', { react, 'react-native': natives, 'expo-audio': audio, '../services/speechService': speech, '../constants/copy': copy });
  const feedback = loadMobile('services/errorFeedback.ts', { './walklinApi': api });
  const controller = loadMobile('hooks/useAssistantSession.ts', {
    react, 'react-native': natives, 'expo-audio': audio,
    'expo-camera': { useCameraPermissions: () => [{ granted: overrides.cameraGranted !== false }, async () => ({ granted: overrides.cameraGranted !== false }), async () => ({ granted: overrides.cameraGranted !== false })] },
    '../constants/copy': copy, '../services/speechService': speech, '../services/walklinApi': api,
    '../services/memoryIdentity': { getOrRegisterMemoryIdentity: async (_token, register) => { await register({ memory_secret: 'test-memory-secret', memory_owner_id: 'memory-owner' }); return { ownerId: 'memory-owner', secret: 'test-memory-secret' }; } },
    '../services/errorFeedback': feedback, './useLocalAudio': localAudio,
    '../services/webrtcService': { captureCamera: overrides.capture ?? (async () => stream), createPublisherConnection: overrides.createPeer ?? (async () => peer), negotiatePublisher: async () => {} },
  }, { console: { log() {}, error() {} }, ...overrides.timers }).useAssistantSession;
  let current;
  function render(language = 'English', voiceFeedbackEnabled = false) { index = 0; effects = []; current = controller(language, voiceFeedbackEnabled, overrides.backend); for (const effect of effects) effect(); }
  async function pair() { render(); await new Promise(resolve => setImmediate(resolve)); render(); await current.enroll(); render(); }
  return { calls, peer, stream, render, pair, get current() { return current; }, background: () => appListeners.forEach(listener => listener('background')), unmount: () => cleanups.forEach(cleanup => cleanup?.()) };
}

test('backend switch guard blocks pairing and camera lifecycle operations in both directions', async () => {
  let switching = false;
  let credentialsCleared = 0;
  const screen = mobileScreen({ backend: {
    isSwitching: () => switching,
    clearAuthorization: () => { credentialsCleared++; },
  } });
  try {
    await screen.pair();
    assert.equal(screen.current.canSwitchBackend(), true);
    switching = true;
    screen.render();
    await screen.current.enroll();
    await screen.current.handleMainPress();
    assert.equal(screen.calls.paired, 1);
    assert.equal(screen.calls.created, 0);
    switching = false;
    const starting = screen.current.handleMainPress();
    assert.equal(screen.current.canSwitchBackend(), false);
    await starting;
    screen.render();
    assert.equal(screen.current.canSwitchBackend(), false);
    await screen.current.handleMainPress();
    screen.render();
    assert.equal(screen.current.canSwitchBackend(), true);
    screen.current.resetBackendState();
    screen.render();
    assert.equal(screen.current.pairedDevice, null);
    assert.equal(credentialsCleared, 1);
  } finally { screen.unmount(); }
});

test('mobile Start lock prevents duplicate sessions and Stop releases tracks and ends the session', async () => {
  const screen = mobileScreen(); await screen.pair();
  const start = screen.current.handleMainPress;
  await Promise.all([start(), start()]);
  assert.equal(screen.calls.created, 1);
  screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
  await screen.current.handleMainPress();
  assert.equal(screen.calls.ended, 1); assert.equal(screen.calls.stopped, 1);
  screen.unmount();
});

test('recognized text uses the response locale and current speech preference, and remote end releases only the matching session', async () => {
  const screen = mobileScreen();
  try {
    await screen.pair();
    await screen.current.handleMainPress();
    screen.peer.connectionState = 'connected';
    screen.peer.onconnectionstatechange();
    screen.render('English', true);
    assert.equal(screen.current.ownsActiveCamera('session', 'test-only'), true);
    assert.equal(screen.current.ownsActiveCamera('session', 'other'), false);
    screen.current.readRecognizedText('Bonjour', 'fr');
    assert.equal(screen.calls.speech.at(-1)[0], 'Bonjour');
    assert.equal(screen.calls.speech.at(-1)[1], 'french');
    assert.equal(screen.calls.speech.at(-1)[2].remember, false);
    const count = screen.calls.speech.length;
    screen.render('French', false);
    screen.current.readRecognizedText('Hello', 'en');
    assert.equal(screen.calls.speech.length, count);
    screen.current.acknowledgeEndedSession('other', 'test-only', 'Ended');
    assert.equal(screen.calls.stopped, 0);
    screen.current.acknowledgeEndedSession('session', 'test-only', 'Ended');
    screen.render();
    assert.equal(screen.current.state, 'stopped');
    assert.equal(screen.current.sessionError, 'Ended');
    assert.equal(screen.calls.stopped, 1);
    assert.equal(screen.calls.ended, 0);
    assert.equal(screen.current.ownsActiveCamera('session', 'test-only'), false);
  } finally { screen.unmount(); }
});

test('mobile Stop closes camera AI eligibility before waiting for native audio cleanup', async () => {
  let releaseSpeech;
  let defer = false;
  const screen = mobileScreen({ stopSpeaking: () => defer ? new Promise(resolve => { releaseSpeech = resolve; }) : Promise.resolve() });
  try {
    await screen.pair();
    await screen.current.handleMainPress();
    screen.peer.connectionState = 'connected';
    screen.peer.onconnectionstatechange();
    screen.render();
    assert.equal(screen.current.ownsActiveCamera('session', 'test-only'), true);
    screen.peer.connectionState = 'disconnected';
    assert.equal(screen.current.ownsActiveCamera('session', 'test-only'), false);
    screen.peer.connectionState = 'connected';
    defer = true;
    const stopping = screen.current.handleMainPress();
    screen.render();
    assert.equal(screen.current.state, 'stopping');
    assert.equal(screen.current.ownsActiveCamera('session', 'test-only'), false);
    assert.equal(screen.calls.stopped, 1);
    releaseSpeech();
    await stopping;
  } finally { screen.unmount(); }
});

test('mobile enrollment deduplicates attempts, retries after a network failure, and reuses live credentials without media', async () => {
  let fail, attempts = 0;
  const screen = mobileScreen({
    autoEnrollMobile: async () => {
      if (++attempts === 1) return new Promise((_, reject) => { fail = reject; });
      return { access_token: 'test-only', device_id: 'device', expires_in_seconds: 28800 };
    },
  });
  try {
    screen.render();
    const first = screen.current.enroll();
    await screen.current.enroll();
    assert.equal(attempts, 1);
    fail(new Error('Offline')); await first; screen.render();
    assert.equal(screen.current.enrollmentError, true);
    assert.equal(screen.current.pairedDevice, null);
    await screen.current.enroll(); screen.render();
    assert.equal(screen.current.pairedDevice.device_id, 'device');
    await screen.current.enroll();
    assert.equal(attempts, 2);
    assert.equal(screen.calls.created, 0);
    assert.equal(screen.calls.recorded, 0);
  } finally { screen.unmount(); }
});

test('memory retry refreshes a bearer rejected after backend restart and preserves secure identity', async () => {
  let enrollments = 0, registrationAttempts = 0;
  const screen = mobileScreen({
    autoEnrollMobile: async () => {
      const number = ++enrollments;
      return { access_token: `token-${number}`, device_id: `device-${number}`, expires_in_seconds: 28800 };
    },
    registerMemoryIdentity: async (_token, _secret, ownerId) => {
      if (++registrationAttempts === 1) throw new ApiError(401, 'invalid_bearer');
      return { memory_owner_id: ownerId ?? 'memory-owner' };
    },
  });
  try {
    await screen.pair();
    await new Promise(resolve => setImmediate(resolve)); screen.render();
    assert.equal(screen.current.memoryRegistrationError, true);
    assert.equal(screen.current.memoryIdentity, null);

    await screen.current.retryMemoryRegistration();
    await new Promise(resolve => setImmediate(resolve)); screen.render();

    assert.equal(enrollments, 2);
    assert.equal(screen.current.pairedDevice.access_token, 'token-2');
    assert.equal(screen.current.memoryRegistrationError, false);
    assert.equal(screen.current.memoryIdentity.ownerId, 'memory-owner');
    assert.equal(screen.calls.memoryRegistrations.length, 2);
    assert.equal(screen.calls.memoryRegistrations[0].memory_secret, screen.calls.memoryRegistrations[1].memory_secret);
    assert.equal(screen.calls.memoryRegistrations[1].memory_owner_id, 'memory-owner');
    assert.equal(screen.calls.created, 0, 'recovering memory does not start a camera session');
  } finally { screen.unmount(); }
});

test('memory retry reuses a valid bearer after a transient registration failure', async () => {
  let registrationAttempts = 0;
  const screen = mobileScreen({
    registerMemoryIdentity: async (_token, _secret, ownerId) => {
      if (++registrationAttempts === 1) throw new Error('temporarily offline');
      return { memory_owner_id: ownerId ?? 'memory-owner' };
    },
  });
  try {
    await screen.pair();
    await new Promise(resolve => setImmediate(resolve)); screen.render();
    assert.equal(screen.current.memoryRegistrationError, true);
    await screen.current.retryMemoryRegistration();
    await new Promise(resolve => setImmediate(resolve)); screen.render();
    assert.equal(screen.calls.paired, 1, 'non-authentication failures must not issue another bearer');
    assert.equal(screen.current.memoryIdentity.ownerId, 'memory-owner');
    assert.equal(registrationAttempts, 2);
  } finally { screen.unmount(); }
});

test('invalid persistent memory credentials retry without replacing the bearer or owner', async () => {
  let registrations = 0;
  const screen = mobileScreen({
    registerMemoryIdentity: async () => {
      registrations++;
      throw new ApiError(401, 'invalid_memory_identity');
    },
  });
  try {
    await screen.pair();
    await new Promise(resolve => setImmediate(resolve)); screen.render();
    assert.equal(screen.current.memoryRegistrationError, true);
    await screen.current.retryMemoryRegistration();
    await new Promise(resolve => setImmediate(resolve)); screen.render();
    assert.equal(registrations, 2);
    assert.equal(screen.calls.paired, 1, 'identity rejection must not silently enroll a replacement installation');
    assert.equal(screen.calls.memoryRegistrations[0].memory_owner_id, screen.calls.memoryRegistrations[1].memory_owner_id);
    assert.equal(screen.calls.memoryRegistrations[0].memory_secret, screen.calls.memoryRegistrations[1].memory_secret);
  } finally { screen.unmount(); }
});

test('settings retry refreshes rejected mobile auth and then reloads persisted memory settings', async () => {
  const ApiErrorForMemory = class extends Error { constructor(status, code) { super(`HTTP ${status}`); this.status = status; this.code = code; } };
  const calls = [], retries = [];
  const identity = { ownerId: 'persisted-owner', secret: 'private-memory-secret' };
  const assistant = {
    pairedDevice: { access_token: 'rejected-bearer' }, memoryIdentity: identity,
    memoryInitializing: false, memoryRegistrationError: false,
    async retryMemoryRegistration(force) {
      retries.push(force);
      this.pairedDevice = { access_token: 'renewed-bearer' };
    },
  };
  const ui = { Button: Symbol('Button'), Card: Symbol('Card'), Notice: Symbol('Notice'), styles: { sectionTitle: {}, body: {} } };
  const slots = []; let cursor = 0, pendingEffects = [];
  const react = {
    useState(initial) { const slot = cursor++; slots[slot] ??= typeof initial === 'function' ? initial() : initial; return [slots[slot], value => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }]; },
    useRef(value) { const slot = cursor++; return slots[slot] ??= { current: value }; },
    useEffect(effect, deps) { const slot = cursor++; if (!slots[slot] || deps.some((item, i) => item !== slots[slot][i])) { slots[slot] = deps; pendingEffects.push(effect); } },
  };
  const jsx = (type, props) => ({ type, props });
  const screen = loadMobile('components/MemoryFeatures.tsx', {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
    'react-native': { Switch: Symbol('Switch'), Text: Symbol('Text'), TextInput: Symbol('TextInput'), View: Symbol('View') },
    '../state/AssistantProvider': { useWalklin: () => ({ assistant, preferences: { language: 'English' } }) },
    '../services/walklinApi': {
      ApiError: ApiErrorForMemory,
      getMemorySettings: async (token, requestIdentity) => {
        calls.push({ token, requestIdentity });
        if (calls.length === 1) throw new ApiErrorForMemory(401, 'invalid_bearer');
        return { image_retrieval_enabled: true };
      },
      setMemorySettings: async () => ({ image_retrieval_enabled: true }),
      askHistoricalMemory: async () => ({ answer: '', results: [], status: 'no_evidence', explanation: '' }),
    },
    '../services/speechService': { speak: async () => {} },
    './ui': ui,
    '../constants/colors': {},
  });
  function render() {
    cursor = 0; pendingEffects = [];
    const tree = screen.default();
    for (const effect of pendingEffects) effect();
    return tree;
  }
  function find(node, type, result = []) {
    if (Array.isArray(node)) { for (const child of node) find(child, type, result); return result; }
    if (!node || typeof node !== 'object') return result;
    if (node.type === type) result.push(node);
    find(node.props?.children, type, result);
    return result;
  }

  try {
    render();
    await new Promise(resolve => setImmediate(resolve));
    const retry = find(render(), ui.Button).find(button => button.props.label === 'Retry');
    assert.ok(retry, '401 settings error should offer retry');
    retry.props.onPress();
    assert.deepEqual(retries, [true], 'settings retry must request bearer renewal');
    render();
    await new Promise(resolve => setImmediate(resolve));
    render();
    assert.deepEqual(calls.map(call => call.token), ['rejected-bearer', 'renewed-bearer']);
    assert.ok(calls.every(call => call.requestIdentity === identity));
    assert.equal(calls[0].requestIdentity.secret, 'private-memory-secret');
    assert.ok(!JSON.stringify(find(render(), ui.Text)).includes('private-memory-secret'));
  } finally { /* the component owns no external resources */ }
});

test('expired mobile credentials are cleared and reenrollment does not restore a session', async () => {
  let now = Date.now(), expired, authorizationClears = 0;
  class Clock extends Date { static now() { return now; } }
  const screen = mobileScreen({
    backend: { isSwitching: () => false, clearAuthorization: () => authorizationClears++ },
    autoEnrollMobile: async () => ({ access_token: 'token', device_id: 'phone', expires_in_seconds: 1 }),
    timers: { Date: Clock, setTimeout: (fn, delay) => { if (delay === 1000) expired = fn; return 1; }, clearTimeout() {} },
  });
  try {
    await screen.pair();
    assert.equal(screen.calls.paired, 1);
    now += 1000; expired(); screen.render();
    assert.equal(screen.current.pairedDevice, null);
    assert.equal(authorizationClears, 1);
    assert.equal(screen.current.automaticEnrollmentPaused, false, 'normal token expiration can recover automatically');
    await screen.current.enroll(); screen.render();
    assert.equal(screen.calls.paired, 2);
    assert.equal(screen.current.activeSession, null);
    assert.equal(screen.calls.created, 0);
    assert.equal(screen.calls.recorded, 0);
  } finally { screen.unmount(); }
});

test('mobile session creation failure is retryable without retaining a false active session', async () => {
  let fail = true;
  const screen = mobileScreen({ createSession: async () => {
    if (fail) throw new ApiError(503);
    return { session_id: 'session-retry', started_at: new Date().toISOString() };
  } });
  try {
    await screen.pair(); await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.current.state, 'error');
    assert.equal(screen.current.activeSession, null);
    assert.match(screen.current.sessionError, /backend|connect|server/i);
    fail = false; await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.current.activeSession.session_id, 'session-retry');
    assert.equal(screen.calls.created, 2);
  } finally { screen.unmount(); }
});

test('mobile denied camera creates no session; denied microphone starts no recording', async () => {
  const screen = mobileScreen({ cameraGranted: false, micGranted: false }); await screen.pair();
  await screen.current.handleMainPress();
  screen.render();
  await screen.current.audio.startRecording();
  screen.render();
  assert.equal(screen.calls.created, 0); assert.equal(screen.calls.recorded, 0);
  assert.equal(screen.current.audio.voiceState, 'error');
  assert.equal(screen.current.audio.audioError, 'permissionDenied');
  assert.match(screen.current.sessionError, /camera/i); screen.unmount();
});

test('mobile failed Stop retains the session for retry without creating another', async () => {
  let fail = true;
  const screen = mobileScreen({ stopFails: () => fail }); await screen.pair();
  await screen.current.handleMainPress();
  screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
  await screen.current.handleMainPress(); screen.render();
  fail = false;
  await screen.current.handleMainPress();
  assert.equal(screen.calls.created, 1); assert.equal(screen.calls.ended, 2);
  screen.unmount();
});

test('manual recording does not acquire the microphone when speech could not stop', async () => {
  const screen = mobileScreen({ stopSpeaking: async () => false });
  try {
    await screen.pair();
    assert.equal(await screen.current.audio.startRecording(), false);
    screen.render();
    assert.equal(screen.calls.recorded, 0);
    assert.equal(screen.current.audio.audioError, 'recordingStartError');
  } finally { screen.unmount(); }
});

test('the dashboard voice recording lease excludes manual capture and camera startup', async () => {
  const screen = mobileScreen();
  try {
    await screen.pair();
    const audio = screen.current.audio;
    const lease = audio.reserveRecording(() => {});
    assert.ok(lease);
    assert.equal(await audio.startRecording(), false);
    await screen.current.handleMainPress();
    assert.equal(screen.calls.created, 0);
    assert.equal(await audio.startRecording(undefined, () => true, lease.owner), true);
    assert.equal(await audio.stopRecording(), undefined);
    await audio.cancelRecording();
    lease.release();
    assert.equal(await audio.startRecording(), true);
    await audio.cancelRecording();
  } finally { screen.unmount(); }
});

test('mobile Stop 401 releases media, explains unconfirmed cleanup, and allows pairing again', async () => {
  const screen = mobileScreen({ stopError: new ApiError(401, 'invalid_bearer') });
  try {
    await screen.pair(); await screen.current.handleMainPress();
    screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
    await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.current.state, 'inactive'); assert.equal(screen.current.pairedDevice, null); assert.equal(screen.current.activeSession, null);
    assert.equal(screen.peer.closed, true); assert.equal(screen.calls.stopped, 1);
    assert.equal(screen.current.authenticationNotice, 'cleanup-unconfirmed');
    assert.equal(screen.current.automaticEnrollmentPaused, true, 'a fresh rejected bearer must not cause an enrollment loop');
    await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.current.pairedDevice, null);
    assert.equal(screen.calls.created, 1); assert.equal(screen.calls.ended, 1);
    await screen.pair(); assert.ok(screen.current.pairedDevice);
  } finally { screen.unmount(); }
});

test('mobile connection announcements use current voice setting without replacing the peer', async () => {
  const screen = mobileScreen();
  try {
    await screen.pair(); screen.render('English', true); await screen.current.handleMainPress();
    const callback = screen.peer.onconnectionstatechange;
    screen.render('English', false);
    screen.peer.connectionState = 'connected'; callback(); screen.render('English', false);
    assert.equal(screen.calls.speech.length, 0); assert.equal(screen.peer.onconnectionstatechange, callback);
    screen.render('French', true); callback(); screen.render('French', true);
    assert.deepEqual(Array.from(screen.calls.speech.at(-1)), ['Diffusion Walklin connectée.', 'french']);
    assert.equal(screen.calls.created, 1); assert.equal(screen.peer.closed, undefined);
    await screen.current.handleMainPress();
  } finally { screen.unmount(); }
});

test('mobile pending Stop announcement also respects voice preferences changed during the request', async () => {
  let finish;
  const screen = mobileScreen({ endSession: () => new Promise(resolve => { finish = resolve; }) });
  try {
    await screen.pair(); screen.render('English', true); await screen.current.handleMainPress();
    screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render('English', true);
    const announcements = screen.calls.speech.length;
    const stopping = screen.current.handleMainPress(); await new Promise(resolve => setImmediate(resolve));
    screen.render('French', false); finish(); await stopping;
    assert.equal(screen.calls.speech.length, announcements);
  } finally { screen.unmount(); }
});

test('mobile unmount during camera capture stops a late stream and ends the backend session', async () => {
  let resolveCapture;
  const screen = mobileScreen({ capture: () => new Promise(resolve => { resolveCapture = resolve; }) });
  await screen.pair(); const starting = screen.current.handleMainPress();
  await new Promise(resolve => setImmediate(resolve));
  screen.unmount(); resolveCapture(screen.stream); await starting;
  assert.equal(screen.calls.ended, 1); assert.equal(screen.calls.stopped, 1);
});

test('mobile language switch retains the controller and selected French announcement', () => {
  const screen = mobileScreen(); screen.render('French');
  assert.equal(screen.current.state, 'inactive'); assert.equal(typeof screen.current.handleMainPress, 'function');
  screen.unmount();
});

test('mobile publisher signals gathered SDP and applies a valid answer', async () => {
  const peer = new Peer(); const offers = [];
  class Description { constructor(value) { Object.assign(this, value); } }
  const service = loadMobile('services/webrtcService.ts', {
    './cameraControl': loadMobile('services/cameraControl.ts'),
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
    './cameraControl': loadMobile('services/cameraControl.ts'),
    'react-native-webrtc': {},
    './walklinApi': { sendWebRTCOffer: async () => { signaled = true; } },
  });
  const negotiating = service.negotiatePublisher(peer, 'session', 'test-only');
  await new Promise(resolve => setImmediate(resolve));
  peer.connectionState = 'closed'; peer.dispatchEvent(new Event('connectionstatechange'));
  await assert.rejects(negotiating, /closed during ICE/);
  assert.equal(signaled, false);
});

test('viewer start is idempotent during negotiation and cannot restart after cleanup', async () => {
  const { viewer, calls } = setup();
  await Promise.all([viewer.start(), viewer.start()]);
  assert.equal(calls.filter(call => call.options?.method === 'POST').length, 1);
  viewer.close(); await viewer.start();
  assert.equal(calls.filter(call => call.options?.method === 'DELETE').length, 1);
  assert.equal(calls.length, 3);
});

test('camera switching applies native facing constraints on the existing live track', async () => {
  const { switchCamera } = loadMobile('services/cameraControl.ts');
  const applied = [];
  const track = { remote: false, readyState: 'live', getConstraints: () => ({ width: 640, deviceId: 'old-device' }), getSettings: () => ({ facingMode: 'environment' }), applyConstraints: async value => applied.push(value) };
  await switchCamera({ getVideoTracks: () => [track] });
  assert.equal(applied[0].facingMode, 'user'); assert.equal(applied[0].width, 640); assert.equal('deviceId' in applied[0], false);
  track.getSettings = () => ({ facingMode: 'user' }); await switchCamera({ getVideoTracks: () => [track] });
  assert.equal(applied[1].facingMode, 'environment');
  track.readyState = 'ended'; await assert.rejects(switchCamera({ getVideoTracks: () => [track] }), /unavailable/);
  assert.equal(applied.length, 2);
});

test('mobile recording rejects overlapping starts and background interruption stops local capture', async () => {
  let recordingStops = 0;
  const recorder = { isRecording: false, prepareToRecordAsync: async () => {}, record() { this.isRecording = true; }, stop: async () => { recordingStops++; recorder.isRecording = false; } };
  const screen = mobileScreen({ recorder }); await screen.pair();
  await Promise.all([screen.current.audio.startRecording(), screen.current.audio.startRecording()]);
  assert.equal(recorder.isRecording, true);
  screen.background(); screen.render();
  assert.equal(screen.current.state, 'stopped'); assert.equal(screen.calls.created, 0);
  assert.equal(recordingStops, 1); assert.equal(recorder.isRecording, false);
  screen.unmount();
});

test('local recording status updates do not tear down the camera session, and session Stop cancels capture', async () => {
  const screen = mobileScreen({ micGranted: true }); await screen.pair();
  await screen.current.handleMainPress();
  screen.peer.connectionState = 'connected'; screen.peer.onconnectionstatechange(); screen.render();
  await screen.current.audio.startRecording(); screen.render();
  assert.equal(screen.current.state, 'active');
  assert.equal(screen.calls.ended, 0);
  assert.equal(screen.calls.recorded, 1);
  await screen.current.handleMainPress(); screen.render();
  assert.equal(screen.calls.ended, 1);
  assert.equal(screen.peer.closed, true);
  assert.equal(screen.current.audio.voiceState, 'cancelled');
  screen.unmount();
});

test('mobile API honors caller cancellation, skips pre-aborted requests and removes abort listeners', async () => {
  let calls = 0, signal, removed = 0;
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async (_, options) => { calls++; signal = options.signal; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); },
  });
  const controller = new AbortController();
  const originalRemove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.removeEventListener = (...args) => { removed++; originalRemove(...args); };
  const pending = api.apiRequest('/health', { signal: controller.signal });
  assert.notEqual(signal, controller.signal); controller.abort();
  await assert.rejects(pending, error => error.name === 'RequestCancelledError');
  assert.equal(signal.aborted, true); assert.equal(removed, 1);
  await assert.rejects(api.apiRequest('/health', { signal: controller.signal }), error => error.name === 'RequestCancelledError');
  assert.equal(calls, 1);
});

test('mobile API keeps timeouts distinct from user cancellation and preserves body-read cancellation', async () => {
  let timer;
  const api = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    setTimeout: fn => { timer = fn; return 1; }, clearTimeout() {},
    fetch: async (_, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('abort')))),
  });
  const pending = api.apiRequest('/health', {}, undefined, 1000); timer();
  await assert.rejects(pending, error => error.name !== 'RequestCancelledError' && /1 seconds/.test(error.message));
  let finish;
  const slowBody = loadMobile('services/walklinApi.ts', { './apiConfig': { resolveApiBaseUrl: mobileUrl } }, {
    fetch: async () => ({ ok: true, text: () => new Promise(resolve => { finish = resolve; }) }),
  });
  const controller = new AbortController(); const body = slowBody.apiRequest('/health', { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort(); finish('{"status":"ok"}');
  await assert.rejects(body, error => error.name === 'RequestCancelledError');
});

test('stale publisher callbacks cannot change a replacement session, and preview state follows cleanup', async () => {
  const peers = [];
  const screen = mobileScreen({ createPeer: async () => { const peer = { connectionState: 'new', close() {} }; peers.push(peer); return peer; } });
  try {
    await screen.pair(); await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.current.cameraStream, screen.stream);
    const oldCallback = peers[0].onconnectionstatechange;
    peers[0].connectionState = 'connected'; oldCallback(); screen.render();
    await screen.current.handleMainPress(); screen.render(); assert.equal(screen.current.cameraStream, null);
    await screen.current.handleMainPress(); peers[1].connectionState = 'connected'; peers[1].onconnectionstatechange(); screen.render();
    peers[0].connectionState = 'failed'; oldCallback(); screen.render();
    assert.equal(screen.current.state, 'active'); assert.equal(screen.current.cameraStream, screen.stream);
    assert.equal(screen.calls.created, 2);
  } finally { screen.unmount(); }
});

test('unexpected camera track termination stops the publisher and retains ownership for explicit Stop', async () => {
  let stopped = 0;
  const track = { stop() { stopped++; } };
  const stream = { getTracks: () => [track], toURL: () => 'camera' };
  const screen = mobileScreen({ capture: async () => stream });
  try {
    await screen.pair(); await screen.current.handleMainPress(); screen.render(); track.onended(); screen.render();
    assert.equal(screen.current.state, 'error'); assert.equal(screen.current.cameraStream, null);
    assert.equal(stopped, 1); assert.ok(screen.current.activeSession);
    await screen.current.handleMainPress(); screen.render(); assert.equal(screen.calls.ended, 1); assert.equal(screen.calls.created, 1);
  } finally { screen.unmount(); }
});

test('backgrounding during session creation retains late ownership when compensating Stop fails', async () => {
  let finish, fail = true;
  const screen = mobileScreen({ createSession: () => new Promise(resolve => { finish = resolve; }), stopFails: () => fail });
  try {
    await screen.pair(); const start = screen.current.handleMainPress();
    await new Promise(resolve => setImmediate(resolve)); screen.background();
    finish({ session_id: 'late', started_at: new Date().toISOString() }); await start; screen.render();
    assert.equal(screen.current.state, 'error'); assert.equal(screen.current.activeSession.session_id, 'late');
    fail = false; await screen.current.handleMainPress(); screen.render();
    assert.equal(screen.calls.created, 1); assert.equal(screen.calls.ended, 2); assert.equal(screen.current.activeSession, null);
  } finally { screen.unmount(); }
});
// Historical Memory regression tests

function memoryIdentityFixture() {
  const storage = new Map();
  const requests = [];
  let backendUrl = 'http://192.168.1.25:8000/api/v1';
  let generated = 0;

  const imports = {
    'expo-crypto': {
      CryptoDigestAlgorithm: { SHA256: 'SHA-256' },

      digestStringAsync: async (_, value) => {
        const bytes = new TextEncoder().encode(value);
        const digest = await globalThis.crypto.subtle.digest(
          'SHA-256', bytes
        );

        return Buffer.from(digest).toString('hex');
      },

      getRandomBytesAsync: async size => {
        generated++;
        return new Uint8Array(size).fill(generated);
      },
    },

    'expo-secure-store': {
      getItemAsync: async key => {
        assert.match(key, /^[A-Za-z0-9._-]+$/);
        return storage.get(key) ?? null;
      },

      setItemAsync: async (key, value) => {
        assert.match(key, /^[A-Za-z0-9._-]+$/);
        storage.set(key, value);
      },
    },

    './apiConfig': {
      backendConnection: {
        getUrl: () => backendUrl,
      },
    },
  };

  const load = () => loadMobile(
    'services/memoryIdentity.ts',
    imports
  );

  const post = async body => {
    requests.push(body);

    return {
      memory_owner_id:
        body.memory_owner_id ?? `owner-${requests.length}`,
    };
  };

  return {
    load,
    post,
    storage,
    requests,
    generated: () => generated,
    switchBackend: value => {
      backendUrl = value;
    },
  };
}

test('memory identity generates and securely persists a 32-byte secret', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  const identity = await service.getOrRegisterMemoryIdentity(
    'test-token', fixture.post
  );

  assert.match(identity.secret, /^[a-f0-9]{64}$/);
  assert.equal(identity.ownerId, 'owner-1');
  assert.equal(fixture.storage.size, 2);
  assert.equal(fixture.generated(), 1);

  assert.equal(
    fixture.requests[0].memory_secret,
    identity.secret
  );
});

test('memory identity survives a mobile application restart', async () => {
  const fixture = memoryIdentityFixture();

  const first = await fixture.load()
    .getOrRegisterMemoryIdentity('token-one', fixture.post);

  const second = await fixture.load()
    .getOrRegisterMemoryIdentity('token-two', fixture.post);

  assert.equal(first.ownerId, second.ownerId);
  assert.equal(first.secret, second.secret);
  assert.equal(fixture.generated(), 1);

  assert.equal(
    fixture.requests[1].memory_owner_id,
    first.ownerId
  );
});

test('memory identity remains isolated between backend URLs', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  const first = await service.getOrRegisterMemoryIdentity(
    'token-one', fixture.post
  );

  fixture.switchBackend(
    'http://192.168.1.26:8000/api/v1'
  );

  const second = await service.getOrRegisterMemoryIdentity(
    'token-two', fixture.post
  );

  assert.notEqual(first.secret, second.secret);
  assert.notEqual(first.ownerId, second.ownerId);
  assert.equal(fixture.storage.size, 4);

  fixture.switchBackend(
    'http://192.168.1.25:8000/api/v1'
  );

  const restored = await service.getOrRegisterMemoryIdentity(
    'token-three', fixture.post
  );

  assert.equal(restored.ownerId, first.ownerId);
  assert.equal(restored.secret, first.secret);
});

test('concurrent memory registration shares one operation', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  const identities = await Promise.all([
    service.getOrRegisterMemoryIdentity(
      'test-token', fixture.post
    ),
    service.getOrRegisterMemoryIdentity(
      'test-token', fixture.post
    ),
    service.getOrRegisterMemoryIdentity(
      'test-token', fixture.post
    ),
  ]);

  assert.equal(fixture.generated(), 1);
  assert.equal(fixture.requests.length, 1);

  assert.ok(identities.every(
    identity =>
      identity.ownerId === identities[0].ownerId &&
      identity.secret === identities[0].secret
  ));
});

test('memory registration failure preserves the secret for retry', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  let originalSecret;

  await assert.rejects(
    service.getOrRegisterMemoryIdentity(
      'test-token',
      async body => {
        originalSecret = body.memory_secret;
        throw new Error('Registration unavailable');
      }
    ),
    /Registration unavailable/
  );

  const recovered = await service.getOrRegisterMemoryIdentity(
    'test-token', fixture.post
  );

  assert.equal(recovered.secret, originalSecret);
  assert.equal(fixture.generated(), 1);
});

test('memory identity rejects unexpected owner replacement', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  const original = await service.getOrRegisterMemoryIdentity(
    'test-token', fixture.post
  );

  await assert.rejects(
    service.getOrRegisterMemoryIdentity(
      'test-token',
      async () => ({ memory_owner_id: 'different-owner' })
    ),
    /Memory owner identity changed/
  );

  const restored = await service.getOrRegisterMemoryIdentity(
    'test-token', fixture.post
  );

  assert.equal(restored.ownerId, original.ownerId);
  assert.equal(restored.secret, original.secret);
});

test('memory identity rejects incomplete stored credentials', async () => {
  const fixture = memoryIdentityFixture();
  const service = fixture.load();

  await service.getOrRegisterMemoryIdentity(
    'test-token', fixture.post
  );

  for (const key of fixture.storage.keys()) {
    if (key.endsWith('.secret')) {
      fixture.storage.delete(key);
    }
  }

  await assert.rejects(
    service.getOrRegisterMemoryIdentity(
      'test-token', fixture.post
    ),
    /Stored memory credentials are incomplete/
  );

  assert.equal(fixture.generated(), 1);
  assert.equal(fixture.requests.length, 1);
});

test('memory identity requires mobile authentication', async () => {
  const fixture = memoryIdentityFixture();

  await assert.rejects(
    fixture.load().getOrRegisterMemoryIdentity(
      '', fixture.post
    ),
    /Mobile authentication required/
  );

  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.storage.size, 0);
});

test('memory API preserves bearer and ownership headers', async () => {
  const calls = [];

  const api = loadMobile(
    'services/walklinApi.ts',
    {},
    {
      fetch: async (url, options) => {
        calls.push({ url, options });

        let result = {};

        if (url.endsWith('/sessions')) {
          result = { session_id: 'session-one' };
        } else if (url.endsWith('/memory/identity')) {
          result = { memory_owner_id: 'owner-one' };
        } else if (url.endsWith('/memory/settings')) {
          result = {
            image_retrieval_enabled:
              options.method === 'PUT'
          };
        } else if (url.endsWith('/memory/ask')) {
          result = {
            status: 'no_evidence',
            answer: 'No matching evidence.',
            explanation: 'No matching frames.',
            results: [],
          };
        }

        return new Response(JSON.stringify(result));
      },
    }
  );

  const identity = {
    ownerId: 'owner-one',
    secret: 'test-only-memory-secret',
  };

  const device = {
    device_id: 'phone-one',
    access_token: 'test-bearer',
  };

  await api.registerMemoryIdentity(
    device.access_token, identity.secret
  );

  await api.createSession(device, 'en', identity);

  const initial = await api.getMemorySettings(
    device.access_token, identity
  );

  assert.equal(initial.image_retrieval_enabled, false);

  const updated = await api.setMemorySettings(
    device.access_token, identity, true
  );

  assert.equal(updated.image_retrieval_enabled, true);

  const answer = await api.askHistoricalMemory(
    device.access_token,
    identity,
    'Where did I last see my keys?',
    'en'
  );

  assert.equal(answer.status, 'no_evidence');
  assert.equal(answer.results.length, 0);

  for (const call of calls) {
    assert.equal(
      call.options.headers.Authorization,
      'Bearer test-bearer'
    );

    assert.ok(!call.url.includes(identity.secret));
  }

  for (const call of calls.slice(1)) {
    assert.equal(
      call.options.headers['X-Walklin-Memory-Id'],
      identity.ownerId
    );

    assert.equal(
      call.options.headers['X-Walklin-Memory-Secret'],
      identity.secret
    );
  }

  assert.deepEqual(
    JSON.parse(calls[3].options.body),
    { image_retrieval_enabled: true }
  );

  assert.ok(calls[4].url.endsWith('/memory/ask'));

  assert.equal(
    JSON.parse(calls[4].options.body).query_text,
    'Where did I last see my keys?'
  );
});

test('memory API does not expose credentials in authentication errors', async () => {
  const secret = 'private-memory-test-secret';

  const api = loadMobile(
    'services/walklinApi.ts',
    {},
    {
      fetch: async () => new Response(
        JSON.stringify({ detail: secret }),
        { status: 401 }
      ),
    }
  );

  await assert.rejects(
    api.getMemorySettings(
      'test-token',
      { ownerId: 'owner-one', secret }
    ),
    error =>
      error.status === 401 &&
      !error.message.includes(secret)
  );
});

test('memory API distinguishes a stale bearer from rejected persistent identity without exposing details', async () => {
  let detail = 'Invalid or expired access token.';
  const api = loadMobile(
    'services/walklinApi.ts',
    {},
    { fetch: async () => new Response(JSON.stringify({ detail }), { status: 401 }) }
  );
  const identity = { ownerId: 'owner-one', secret: 'private-memory-secret' };
  await assert.rejects(api.getMemorySettings('old-bearer', identity), error =>
    error.status === 401 && error.code === 'invalid_bearer' && !error.message.includes(detail));
  detail = 'Invalid persistent memory credentials';
  await assert.rejects(api.getMemorySettings('fresh-bearer', identity), error =>
    error.status === 401 && error.code === 'invalid_memory_identity' && !error.message.includes(detail));
});
