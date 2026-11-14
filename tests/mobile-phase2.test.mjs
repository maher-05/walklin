import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../mobile/node_modules/typescript/lib/typescript.js';

function load(file, imports = {}, globals = {}) {
  const source = readFileSync(new URL(`../mobile/src/${file}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => { assert.ok(key in imports, key); return imports[key]; }, setTimeout, clearTimeout, ...globals });
  return exports;
}
function mount(file, name, imports, args = [], globals = {}) {
  const slots = [], cleanups = [];
  let cursor = 0, effects, current, mounted = true;
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { assert.ok(mounted, 'update after unmount'); slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || deps.some((value, n) => value !== slots[i][n])) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = effect(); }); } },
  };
  const hook = load(file, { react, ...imports }, globals)[name];
  function render(next = args) { args = next; cursor = 0; effects = []; current = hook(...args); for (const effect of effects) effect(); }
  async function flush() { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); render(); } }
  render();
  return { render, flush, get current() { return current; }, unmount() { mounted = false; cleanups.forEach(cleanup => cleanup?.()); } };
}
const copy = load('constants/copy.ts');
const colors = load('constants/colors.ts');
const theme = load('constants/theme.ts', { './colors': colors });
const jsx = (type, props) => ({ type, props });
const natives = Object.fromEntries(['View', 'Text', 'Pressable', 'ActivityIndicator', 'KeyboardAvoidingView', 'ScrollView'].map(name => [name, name]));
const ui = load('components/ui.tsx', {
  'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { ...natives, StyleSheet: { create: value => value }, Platform: { OS: 'android' } },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' }, '../constants/theme': theme,
});

test('mobile preferences hydrate existing settings, persist language and serialize rapid writes', async () => {
  const writes = [], speech = [];
  const values = { '@walklin/voiceFeedbackEnabled': 'false', '@walklin/speechSpeed': 'slow', '@walklin/language': 'French' };
  const screen = mount('hooks/usePreferences.ts', 'usePreferences', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async key => values[key], multiSet: async pairs => { writes.push(pairs); for (const [key, value] of pairs) values[key] = value; } } },
    '../services/speechService': { setSpeechSpeed: value => speech.push(value), stopSpeaking: async () => {} },
  });
  await screen.flush();
  assert.equal(screen.current.loaded, true); assert.equal(screen.current.language, 'French'); assert.equal(screen.current.voiceFeedbackEnabled, false); assert.equal(screen.current.speechSpeed, 'slow');
  assert.equal(writes.length, 0, 'hydration must not overwrite stored settings');
  screen.current.setVoiceFeedback(true); screen.render(); screen.current.setLanguage('English'); screen.render(); screen.current.setSpeed('fast'); await screen.flush();
  assert.equal(values['@walklin/language'], 'English'); assert.equal(values['@walklin/voiceFeedbackEnabled'], 'true'); assert.equal(values['@walklin/speechSpeed'], 'fast');
  assert.equal(speech.at(-1), 'fast'); screen.unmount();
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

test('English and French cover identical mobile UI keys with honest unavailable-feature labels', () => {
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

test('root layout places the assistant owner above Router and the pairing modal', () => {
  const root = load('app/_layout.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider' }, 'expo-status-bar': { StatusBar: 'StatusBar' },
    '../state/AssistantProvider': { AssistantProvider: 'AssistantProvider' },
    '../navigation/AppNavigator': { __esModule: true, default: 'AppNavigator' }, '../components/PairingSheet': { __esModule: true, default: 'PairingSheet' },
  }).default();
  assert.equal(root.type, 'SafeAreaProvider'); assert.equal(root.props.children.type, 'AssistantProvider');
  assert.deepEqual(Array.from(root.props.children.props.children, node => node.type), ['StatusBar', 'AppNavigator', 'PairingSheet']);
});

test('assistant controls localize Start/Stop and paired navigation never re-pairs an active session', () => {
  const paths = []; let pairings = 0;
  const context = {
    preferences: { language: 'English' }, health: { status: 'online' },
    assistant: { state: 'inactive', speechStatus: 'idle', sessionSeconds: 0, audio: { recorderState: {}, micPermission: true }, permission: { granted: true },
      setPairingModalVisible: () => pairings++, handleMainPress() {} },
  };
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'expo-router': { router: { push: path => paths.push(path) } },
    'react-native': { ...natives, StyleSheet: { create: value => value } },
    '../state/AssistantProvider': { useWalklin: () => context }, '../constants/copy': copy, '../constants/colors': colors,
    '../components/ui': { ...Object.fromEntries(['Badge', 'Button', 'Card', 'Heading', 'Notice', 'Screen'].map(name => [name, name])), styles: ui.styles },
    ...Object.fromEntries(['AssistantOrb', 'CameraPreview', 'LocalTools'].map(name => [`../components/${name}`, { __esModule: true, default: name }])),
  };
  const screen = mount('screens/DashboardScreen.tsx', 'default', imports);
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
  let all = nodes(screen.current);
  assert.ok(all.some(node => node.type === 'Button' && node.props.label === copy.default.English.start));
  all.find(node => node.type === 'Pressable').props.onPress(); assert.equal(pairings, 1);
  context.preferences.language = 'French'; context.assistant.state = 'active'; context.assistant.isActive = true;
  context.assistant.pairedDevice = { access_token: 'not-rendered' }; screen.render(); all = nodes(screen.current);
  assert.ok(all.some(node => node.type === 'Button' && node.props.label === copy.default.French.stop));
  all.find(node => node.type === 'Pressable').props.onPress(); assert.deepEqual(paths, ['/settings']); assert.equal(pairings, 1);
  context.assistant.state = 'error'; screen.render();
  assert.ok(nodes(screen.current).some(node => node.type === 'Button' && node.props.label === copy.default.French.retryStop));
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
  voices = []; await speech.replayLastSpeech(); assert.equal(spoken.length, 2); assert.equal(statuses.at(-1), 'unavailable');
  await speech.stopSpeaking(); assert.equal(statuses.at(-1), 'idle');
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
