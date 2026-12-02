import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../mobile/node_modules/typescript/lib/typescript.js';
import * as contract from '../web/src/services/linkContract.ts';
import * as linksApi from '../web/src/services/dashboardLinks.ts';
import { ApiError } from '../web/src/services/api.ts';
import { poll } from '../web/src/services/polling.ts';

const future = () => new Date(Date.now() + 180000).toISOString();
const phone = { link_id: 'link', phone_device_id: 'phone', phone_name: 'My phone', approved_at: '2026-11-13T12:00:00Z', status: 'active' };
const dashboard = { link_id: 'link', dashboard_device_id: 'browser', dashboard_name: 'Browser label', approved_at: phone.approved_at, status: 'active' };
const session = { session_id: 'session', link_id: 'link', phone_name: 'My phone', started_at: phone.approved_at, language: 'en', stream_state: 'ready' };
const preview = () => ({ request_id: 'request', dashboard_device_id: 'browser', dashboard_name: 'Browser label', expires_at: future(), status: 'pending' });
const approval = () => ({ request_id: 'request', approval_code: '12345678', expires_in_seconds: 180, expires_at: future(), status: 'pending' });
const tick = () => new Promise(resolve => setImmediate(resolve));

function compile(file, imports, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => { assert.ok(name in imports, `Missing double: ${name}`); return imports[name]; }, setTimeout, clearTimeout, AbortController, ...globals });
  return exports;
}
const mobileCopy = compile('mobile/src/constants/copy.ts', {});
const mobileColors = compile('mobile/src/constants/colors.ts', {});
const mobileTheme = compile('mobile/src/constants/theme.ts', { './colors': mobileColors });

// Run actual component handlers/effects with host/native/network doubles. No physical-device claim.
function harness(file, imports, props, globals = {}) {
  const slots = [], cleanups = [];
  let index = 0, dirty = true, tree, effects = [], mounted = true;
  const react = {
    useState(initial) { const i = index++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { assert.ok(mounted, 'update after unmount'); const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; } }]; },
    useRef(initial) { const i = index++; return slots[i] ??= { current: initial }; },
    useCallback(fn, deps) { const i = index++; if (!slots[i] || deps.some((dep, n) => dep !== slots[i].deps[n])) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) { const i = index++; if (!slots[i] || deps.some((dep, n) => dep !== slots[i][n])) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  react.useLayoutEffect = react.useEffect;
  const jsx = (type, props) => typeof type === 'function' && type.name === 'LinkButton' ? type(props) : ({ type, props });
  const intervals = new Map(); let intervalId = 0;
  const component = compile(file, { ...imports, react, 'react/jsx-runtime': { jsx, jsxs: jsx } }, {
    setInterval: fn => { intervals.set(++intervalId, fn); return intervalId; }, clearInterval: id => intervals.delete(id), ...globals,
  }).default;
  function nodes(node = tree) {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(child => nodes(child ?? null));
    return [node, ...nodes(node.props?.children ?? null)];
  }
  function render() {
    for (let loops = 0; dirty; loops++) {
      assert.ok(loops < 30, 'render loop'); dirty = false; index = 0; effects = []; tree = component(props);
      for (const node of nodes()) if (node.props?.ref && node.type === 'video') node.props.ref.current = globals.media;
      for (const effect of effects) effect();
    }
  }
  async function flush() { for (let i = 0; i < 4; i++) { await tick(); render(); } }
  function text(node) { return typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : ''; }
  function button(label) { const node = nodes().find(node => ['button', 'Pressable'].includes(node.type) && text(node) === label); assert.ok(node, `Button ${label}`); return node.props; }
  render();
  return { render, flush, nodes, button, text: () => text(tree), props, intervals, update(nextProps) { Object.assign(props, nextProps); dirty = true; render(); }, unmount() { for (const cleanup of cleanups) cleanup?.(); mounted = false; } };
}

function mobile(apiOverrides = {}) {
  const calls = { preview: 0, approve: 0, revoke: 0, list: 0, alerts: [] };
  const api = {
    previewDashboard: async () => { calls.preview++; return preview(); },
    approveDashboard: async () => { calls.approve++; return dashboard; },
    listDashboards: async () => { calls.list++; return [dashboard]; },
    revokeDashboard: async () => { calls.revoke++; }, ...apiOverrides,
  };
  const native = Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'].map(key => [key, key]));
  const screen = harness('mobile/src/components/LinkedDashboards.tsx', {
    'react-native': { ...native, StyleSheet: { create: value => value }, Alert: { alert: (...args) => calls.alerts.push(args) } },
    '../constants/colors': { default: {} }, '../services/walklinApi': { ApiError }, '../services/dashboardLinks': api, '../services/linkContract': contract,
    '../constants/theme': mobileTheme, '../constants/copy': mobileCopy, './ConversationPermissions': { default: 'ConversationPermissions' },
  }, { token: 'mobile-only', french: false, onAuthLost() { calls.authLost = true; } });
  async function open() { await screen.flush(); }
  async function enter() { const input = screen.nodes().find(node => node.type === 'TextInput'); input.props.onChangeText('12345678'); screen.render(); await screen.button('Preview request').onPress(); await screen.flush(); }
  return { ...screen, calls, open, enter };
}

test('mobile request card exposes the named request and explicit accessible decisions', () => {
  const decisions = [];
  const screen = harness('mobile/src/components/DashboardRequests.tsx', {
    'react-native': { Text: 'Text' },
    'expo-router': { useFocusEffect() {} },
    '../state/AssistantProvider': { useWalklin: () => ({
      preferences: { language: 'English' },
      dashboardRequests: { requests: [preview()], busy: null, decide: (...args) => decisions.push(args) },
      dashboardVoice: { cancel() {}, begin() {} },
    }) },
    './ui': { Button: 'button', Card: 'section', Notice: 'p', styles: {} },
  }, {});
  assert.match(screen.text(), /Browser label/);
  const buttons = screen.nodes().filter(node => node.type === 'button');
  assert.deepEqual(buttons.map(node => node.props.label), ['Accept', 'Reject', 'Respond by voice']);
  assert.deepEqual(decisions, []);
  buttons[0].props.onPress(); buttons[1].props.onPress();
  assert.deepEqual(decisions, [['request', 'approve'], ['request', 'reject']]);
  screen.unmount();
});

test('phone settings exposes per-dashboard live chat permissions with server defaults', async () => {
  let focusCleanup;
  let focused = false;
  const permissionApi = {
    listDashboards: async () => [dashboard],
    getConversationPermissions: async () => [{ link_id: 'link', enabled: false, interactive_enabled: false }],
    updateConversationPermissions: async () => ({ link_id: 'link', enabled: true, interactive_enabled: false }),
  };
  const screen = harness('mobile/src/components/ConversationPermissions.tsx', {
    'react-native': {
      ActivityIndicator: 'ActivityIndicator', AppState: { addEventListener: () => ({ remove() {} }) },
      Switch: 'Switch', Text: 'Text', View: 'View',
    },
    'expo-router': { useFocusEffect: fn => { if (!focused) { focused = true; focusCleanup = fn(); } } },
    '../services/walklinApi': { ApiError },
    '../services/dashboardLinks': permissionApi,
    '../services/linkContract': contract,
    './ui': { Button: 'Button' },
    '../constants/colors': { default: {} },
  }, { token: 'mobile-only', french: false, activeSessionId: 'session', onAuthLost() {} });
  await screen.flush();
  assert.match(screen.text(), /Live Dashboard Chat/);
  assert.match(screen.text(), /Share live conversation/);
  assert.match(screen.text(), /Allow dashboard AI questions/);
  const switches = screen.nodes().filter(node => node.type === 'Switch');
  assert.equal(switches.length, 2);
  assert.deepEqual(switches.map(node => node.props.value), [false, false]);
  focusCleanup?.();
  screen.unmount();
});

test('mobile pending request expires at the server timestamp and cannot be revived by an invalid date', () => {
  const api = compile('mobile/src/services/dashboardLinks.ts', { './walklinApi': {}, './linkContract': {} });
  const expiry = Date.parse(preview().expires_at);
  const item = { ...preview(), expires_at: new Date(expiry).toISOString() };
  assert.equal(api.isPendingRequest(item, expiry - 1), true);
  assert.equal(api.isPendingRequest(item, expiry), false);
  assert.equal(api.isPendingRequest({ ...item, expires_at: 'invalid' }, expiry - 1), false);
});

test('mobile revocation requires confirmation and preserves link until successful server response', async () => {
  let resolve;
  const screen = mobile({ revokeDashboard: () => new Promise(done => { resolve = done; }) });
  await screen.open(); screen.button('Revoke access').onPress();
  assert.equal(resolve, undefined);
  screen.calls.alerts[0][2][1].onPress(); await screen.flush();
  assert.match(screen.text(), /Browser label/);
  resolve(); await screen.flush(); assert.match(screen.text(), /Access revoked/);
  assert.doesNotMatch(screen.text(), /Browser label/); screen.unmount();
});

test('mobile handles list errors, authentication loss and ignores late responses on unmount', async () => {
  const failed = mobile({ listDashboards: async () => { throw new ApiError(401); } });
  await failed.open(); assert.equal(failed.calls.authLost, true); assert.match(failed.text(), /Authentication expired/); failed.unmount();
  let resolve;
  const screen = mobile({ listDashboards: () => new Promise(done => { resolve = done; }) });
  await tick(); screen.unmount(); resolve([dashboard]); await tick();
});

test('mobile router updates localized destinations without owning or recreating the assistant', async () => {
  const preferences = { language: 'English', loaded: true };
  const Tabs = Object.assign(() => null, { Screen: 'TabScreen' });
  const screen = harness('mobile/src/navigation/AppNavigator.tsx', {
    'expo-router': { Tabs },
    'react-native': { Text: 'Text', useWindowDimensions: () => ({ fontScale: 1.3 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    '../state/AssistantProvider': { useWalklin: () => ({ preferences }) },
    '../constants/copy': mobileCopy, '../constants/theme': mobileTheme,
    '../components/NavigationIcon': { __esModule: true, default: 'NavigationIcon' },
  }, {});
  assert.deepEqual(screen.nodes().filter(node => node.type === 'TabScreen').map(node => node.props.name), ['index', 'dashboards', 'settings']);
  assert.equal(screen.nodes().find(node => node.type === Tabs).props.screenOptions.tabBarStyle.paddingBottom, 24);
  preferences.language = 'French'; screen.update({}); await screen.flush();
  assert.equal(screen.nodes().find(node => node.type === 'TabScreen' && node.props.name === 'settings').props.options.title, 'Paramètres');
  screen.unmount();
});

function browser(options = {}, globals = {}) {
  const tasks = [], viewers = [], media = { srcObject: null, play: async () => {} };
  const { conversation: conversationOptions = {}, ...dashboardOptions } = options;
  const props = { language: 'en', dashboardToken: 'dashboard-only', onTokenChange(value) { props.dashboardToken = value; }, t: {} };
  const screen = harness('web/src/pages/LiveSessionPage.tsx', {
    '../services/viewer': { createViewer: config => { const viewer = { config, closed: false, start: async () => { config.onState('connecting'); }, close() { this.closed = true; } }; viewers.push(viewer); return viewer; } },
    '../services/api': { ApiError, errorFeedback: () => 'Safe error' },
    '../services/dashboardLinks': { linkedPhones: async () => [phone], activeSessions: async () => [session], ...dashboardOptions },
    '../services/conversation': {
      getConversation: async () => ({ session_id: session.session_id, events: [], next_cursor: null, has_more: false }),
      askDashboard: async () => ({ request_id: 'request', session_id: session.session_id, source_frame_captured_at: new Date().toISOString(), answer: 'I detect a laptop.', language: 'en', capability: 'object_detection', uncertainty: 'detections', processing_ms: 1 }),
      ...conversationOptions,
    },
    '../services/linkContract': contract,
    '../services/polling': { poll: (task, onError) => { const controller = new AbortController(); const item = { controller, async run() { try { await task(controller.signal); } catch (error) { onError(error); } } }; tasks.push(item); void item.run(); return () => controller.abort(); } },
    '../components/DeviceLinking': { default: 'DeviceLinking' },
    '../components/FrameTimeline': { default: 'FrameTimeline' },
  }, props, { media, ...globals });
  return { ...screen, viewers, tasks, media };
}

test('dashboard discovers one ready authorized session and opens exactly one viewer across polls', async () => {
  const screen = browser(); await screen.flush();
  assert.equal(screen.viewers.length, 1); assert.equal(screen.viewers[0].config.token, 'dashboard-only');
  await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers.length, 1);
  screen.unmount(); assert.equal(screen.viewers[0].closed, true);
});

test('camera monitor shows one contextual primary action when no phone is authorized', async () => {
  const screen = browser({ linkedPhones: async () => [], activeSessions: async () => [] });
  await screen.flush();
  const primary = screen.nodes().filter(node => node.type === 'button' && node.props.className === 'primary-button');
  assert.equal(primary.length, 1);
  assert.equal(primary[0].props.children, 'Connect a phone');
  screen.unmount();
});

test('multiple sessions require a selector; waiting publisher never allocates a viewer', async () => {
  const multiple = browser({ activeSessions: async () => [session, { ...session, session_id: 'second' }] });
  await multiple.flush(); assert.equal(multiple.viewers.length, 0);
  multiple.nodes().find(node => node.type === 'select').props.onChange({ target: { value: 'second' } }); await multiple.flush();
  assert.equal(multiple.viewers[0].config.sessionId, 'second'); multiple.unmount();
  const waiting = browser({ activeSessions: async () => [{ ...session, stream_state: 'waiting_for_publisher' }] });
  await waiting.flush(); assert.equal(waiting.viewers.length, 0); assert.match(waiting.text(), /Waiting for publisher/); waiting.unmount();
});

test('session termination closes viewer, fresh session automatically reconnects, revocation closes it', async () => {
  let found = [session], links = [phone];
  const screen = browser({ activeSessions: async () => found, linkedPhones: async () => links }); await screen.flush();
  found = []; await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers[0].closed, true);
  found = [{ ...session, session_id: 'new' }]; await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers.length, 2);
  links = []; await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers[1].closed, true);
  assert.match(screen.text(), /Phone authorization required/); screen.unmount();
});

test('publisher failure needs deliberate retry; auth expiry stops polling and viewer; diagnostics stay available', async () => {
  let expired = false;
  const screen = browser({ linkedPhones: async () => { if (expired) throw new ApiError(401); return [phone]; } }); await screen.flush();
  screen.viewers[0].config.onState('failed'); await screen.flush();
  await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers.length, 1);
  screen.button('Retry live stream').onClick(); await screen.flush(); assert.equal(screen.viewers.length, 2);
  assert.ok(screen.nodes().some(node => node.type === 'details'));
  expired = true; await screen.tasks[0].run(); await screen.flush();
  assert.equal(screen.props.dashboardToken, ''); assert.equal(screen.viewers[1].closed, true);
  assert.equal(screen.tasks[0].controller.signal.aborted, true); screen.unmount();
});

test('stale discovery response after unmount cannot open a viewer', async () => {
  let resolve;
  const screen = browser({ activeSessions: () => new Promise(done => { resolve = done; }) }); await tick();
  screen.unmount(); resolve([session]); await tick(); assert.equal(screen.viewers.length, 0);
});

test('revocation closes the current viewer before another phone session request resolves', async () => {
  let revoked = false, finish;
  const screen = browser({
    linkedPhones: async () => revoked ? [{ ...phone, link_id: 'other-link' }] : [phone],
    activeSessions: async () => revoked ? new Promise(resolve => { finish = resolve; }) : [session],
  });
  await screen.flush(); revoked = true;
  const pending = screen.tasks[0].run(); await tick();
  assert.equal(screen.viewers[0].closed, true, 'close before the active-sessions response');
  assert.equal(screen.media.srcObject, null);
  await screen.flush(); assert.match(screen.text(), /Waiting for publisher/);
  screen.unmount(); finish([session]); await pending; await tick();
  assert.equal(screen.viewers.length, 1, 'late response cannot reopen a revoked viewer');
});

test('English/French changes preserve the peer and localize current statuses and subsequent errors', async () => {
  const screen = browser(); await screen.flush();
  const current = screen.viewers[0];
  assert.match(screen.text(), /Connecting…/);
  screen.update({ language: 'fr' }); await screen.flush();
  assert.match(screen.text(), /Connexion en cours…/);
  assert.equal(screen.viewers.length, 1); assert.equal(current.closed, false);
  current.config.onState('connected'); await screen.flush(); assert.match(screen.text(), /Connecté, en attente de vidéo/);
  current.config.onState('disconnected'); await screen.flush(); assert.match(screen.text(), /Connexion interrompue, récupération en cours/);
  current.config.onState('failed'); await screen.flush(); assert.match(screen.text(), /Échec de la connexion/);
  assert.match(screen.text(), /Diffusion interrompue/); assert.match(screen.text(), /WebRTC: failed/);
  screen.update({ language: 'en' }); await screen.flush(); assert.match(screen.text(), /Connection failed/); assert.match(screen.text(), /Stream interrupted/);
  assert.equal(screen.viewers.length, 1); screen.unmount();
});

test('live session keeps its authenticated token and does not expose manual token entry', async () => {
  const received = [];
  const screen = browser({ linkedPhones: async token => { received.push(token); return [phone]; } }); await screen.flush();
  assert.equal(screen.nodes().some(node => node.type === 'input' && node.props.type === 'password'), false);
  assert.equal(screen.nodes().some(node => /Apply dashboard token/i.test(screen.text(node))), false);
  assert.equal(screen.props.dashboardToken, 'dashboard-only');
  assert.deepEqual(received, ['dashboard-only']);
  assert.equal(screen.viewers[0].closed, false);
  assert.match(screen.text(), /Live conversation/);
  assert.match(screen.text(), /Conversation sharing must be enabled by the phone/i);
  const disclosures = screen.nodes().filter(node => node.type === 'details');
  assert.equal(disclosures.length, 1, 'only advanced diagnostics remain a disclosure');
  assert.equal(screen.nodes().some(node => node.type === 'textarea'), true);
  screen.unmount();
});

test('dashboard conversation polls authorized events and sends a bounded local question', async () => {
  const calls = [];
  const screen = browser({ conversation: {
    getConversation: async (_token, sessionId, after) => ({
      session_id: sessionId,
      events: after === null ? [{ event_id: 1, exchange_id: 'exchange', session_id: sessionId, role: 'assistant', text: 'I detect a laptop.', timestamp: new Date().toISOString(), provider: 'local_yolo', capability: 'object_detection', uncertainty: 'detections', processing_ms: 12, cloud_used: false, request_id: 'request', status: 'completed' }] : [],
      next_cursor: after === null ? 1 : after,
      has_more: false,
    }),
    askDashboard: async (...args) => { calls.push(args); return { request_id: 'request-2', session_id: args[1], source_frame_captured_at: new Date().toISOString(), answer: 'I detect a cup.', language: 'en', capability: 'object_detection', uncertainty: 'detections', processing_ms: 9 }; },
  }});
  await screen.flush();
  assert.match(screen.text(), /I detect a laptop/);
  const input = screen.nodes().find(node => node.type === 'textarea');
  input.props.onChange({ target: { value: 'Is there a cup?' } });
  screen.render();
  const form = screen.nodes().find(node => node.type === 'form' && node.props.className === 'conversation-compose');
  form.props.onSubmit({ preventDefault() {} });
  await screen.flush();
  assert.deepEqual(calls.map(call => call.slice(1, 3)), [['session', 'Is there a cup?']]);
  screen.unmount();
});

test('conversation timeline follows session switching and excludes stale session events', async () => {
  const second = { ...session, session_id: 'second' };
  const screen = browser({
    activeSessions: async () => [session, second],
    conversation: {
      getConversation: async (_token, sessionId) => ({ session_id: sessionId, events: [{ event_id: 1, exchange_id: sessionId, session_id: sessionId, role: 'assistant', text: `Answer for ${sessionId}`, timestamp: new Date().toISOString(), provider: 'local_yolo', capability: 'object_detection', uncertainty: 'detections', processing_ms: 1, cloud_used: false, request_id: 'request', status: 'completed' }], next_cursor: 1, has_more: false }),
    },
  });
  await screen.flush();
  assert.equal(screen.nodes().some(node => node.type === 'textarea'), false);
  screen.nodes().find(node => node.type === 'select').props.onChange({ target: { value: 'second' } });
  await screen.flush();
  assert.match(screen.text(), /Answer for second/);
  assert.doesNotMatch(screen.text(), /Answer for session/);
  screen.unmount();
});

test('dashboard conversation API preserves bearer auth and never adds cloud consent', async () => {
  const calls = [];
  const api = compile('web/src/services/conversation.ts', {
    './api.ts': { request: async (path, token, options) => {
      calls.push({ path, token, options });
      return path.endsWith('/conversation')
        ? { session_id: 'session', events: [], next_cursor: null, has_more: false }
        : { request_id: 'request', session_id: 'session', source_frame_captured_at: new Date().toISOString(), answer: 'A laptop.', language: 'en', capability: 'object_detection', uncertainty: 'detections', processing_ms: 4 };
    } },
  });
  await api.getConversation('dashboard-token', 'session', null);
  await api.askDashboard('dashboard-token', 'session', '  What objects do you see?  ');
  assert.equal(calls[0].token, 'dashboard-token');
  assert.equal(calls[1].token, 'dashboard-token');
  assert.deepEqual(JSON.parse(calls[1].options.body), { question: 'What objects do you see?' });
  assert.equal('cloud_consent' in JSON.parse(calls[1].options.body), false);
});

test('mobile conversation permission API uses the owning mobile bearer and validates both toggles', async () => {
  const calls = [];
  const api = compile('mobile/src/services/dashboardLinks.ts', {
    './linkContract': contract,
    './walklinApi': { apiRequest: async (path, options, token) => {
      calls.push({ path, options, token });
      return options.method === 'PUT'
        ? { session_id: 'session', link_id: 'link', enabled: true, interactive_enabled: true }
        : { session_id: 'session', links: [{ link_id: 'link', dashboard_device_id: 'dashboard', dashboard_name: 'Dashboard', enabled: false, interactive_enabled: false }] };
    } },
  });
  assert.equal((await api.getConversationPermissions('mobile-token', 'session'))[0].interactive_enabled, false);
  assert.equal((await api.updateConversationPermissions('mobile-token', 'session', 'link', true, true)).interactive_enabled, true);
  assert.deepEqual(calls.map(call => call.path), ['/mobile/sessions/session/conversation-sharing', '/mobile/sessions/session/conversation-sharing']);
  assert.ok(calls.every(call => call.token === 'mobile-token'));
  assert.deepEqual(JSON.parse(calls[1].options.body), { link_id: 'link', enabled: true, interactive_enabled: true });
});

test('both contract parsers reject non-string codes and validate status responses with optional link_id', () => {
  const mobileContract = compile('mobile/src/services/linkContract.ts', {});
  for (const parser of [contract, mobileContract]) {
    for (const code of [12345678, null, undefined, ['12345678'], {}, '1234567', '123456789', 'abcdefgh']) {
      assert.throws(() => parser.parseRequest({ ...approval(), approval_code: code }, true));
    }
    assert.equal(parser.parseRequest({ ...approval(), approval_code: '00123456' }, true).approval_code, '00123456');
    for (const seconds of [NaN, Infinity, 0, -1, '180']) assert.throws(() => parser.parseRequest({ ...approval(), expires_in_seconds: seconds }, true));
    const response = { request_id: 'request', status: 'approved', expires_at: future(), link_id: 'link' };
    assert.equal(parser.parseRequest(response).link_id, 'link');
    assert.equal('approval_code' in parser.parseRequest({ ...response, approval_code: 12345678 }), false, 'status response cannot overwrite the validated creation code');
    assert.equal(parser.parseRequest({ ...response, status: 'pending', link_id: null }).link_id, null);
    assert.equal(parser.parseRequest({ request_id: 'request', status: 'expired', expires_at: future() }).status, 'expired');
    for (const link_id of [42, '', {}]) assert.throws(() => parser.parseRequest({ ...response, link_id }));
  }
});

test('approval generation uses dashboard auth and actual API V1 paths; malformed responses fail', async () => {
  const original = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, options) => { calls.push({ url, options }); const data = url.endsWith('link-requests') ? approval() : url.includes('link-requests/') ? { ...approval(), status: 'approved' } : url.endsWith('active-sessions') ? { sessions: [session] } : { links: [phone] }; return new Response(JSON.stringify(data), { status: url.endsWith('link-requests') ? 201 : 200 }); };
  try {
    const result = await linksApi.generateApproval('dashboard-only');
    assert.equal(result.approval_code.length, 8); assert.equal(calls[0].options.headers.Authorization, 'Bearer dashboard-only'); assert.equal(calls[0].options.body, '{}');
    assert.equal((await linksApi.approvalStatus('dashboard-only', 'request')).status, 'approved');
    assert.equal((await linksApi.linkedPhones('dashboard-only')).length, 1);
    assert.equal((await linksApi.activeSessions('dashboard-only')).length, 1);
    globalThis.fetch = async () => new Response('{}'); await assert.rejects(linksApi.generateApproval('dashboard-only'));
  } finally { globalThis.fetch = original; }
});

test('mobile API uses only mobile bearer credentials and exact preview, approve, list and DELETE contracts', async () => {
  const calls = [];
  const api = compile('mobile/src/services/dashboardLinks.ts', {
    './linkContract': contract,
    './walklinApi': { apiRequest: async (path, options, token) => {
      calls.push({ path, options, token });
      return path.endsWith('preview') ? preview() : path.endsWith('approve') ? dashboard : options.method === 'DELETE' ? undefined : { links: [dashboard] };
    } },
  });
  await assert.rejects(api.previewDashboard('mobile-only', '123456')); assert.equal(calls.length, 0);
  await api.previewDashboard('mobile-only', '12345678'); await api.approveDashboard('mobile-only', '12345678');
  await api.listDashboards('mobile-only'); await api.revokeDashboard('mobile-only', 'link/encoded');
  assert.deepEqual(calls.map(call => call.path), ['/mobile/dashboard-links/preview', '/mobile/dashboard-links/approve', '/mobile/dashboard-links', '/mobile/dashboard-links/link%2Fencoded']);
  assert.ok(calls.every(call => call.token === 'mobile-only'));
  assert.equal(calls[0].options.body, '{"approval_code":"12345678"}'); assert.equal(calls[3].options.method, 'DELETE');
});

function connectionPanel(claim, overrides = {}) {
  const tasks = [], created = [], cancelled = [], authorized = [];
  let now = 0;
  const screen = harness('web/src/components/DeviceLinking.tsx', {
    '../services/api': { ApiError },
    '../services/dashboardConnection': {
      availablePhones: async () => [1, 2].map(n => ({ device_id: `phone-${n}`, device_name: `Phone ${n}`, session_active: n === 1 })),
      createConnection: async (id, name) => {
        created.push([id, name]);
        return { request_id: `request-${created.length}`, claim_secret: 'secret-not-for-display', status: 'pending', expires_at: future() };
      },
      claimConnection: claim,
      cancelConnection: async connection => { cancelled.push(connection.request_id); },
      ...overrides,
    },
    '../services/polling': { poll: (task, onError) => {
      const controller = new AbortController();
      tasks.push({ controller, run: async () => {
        try { return await task(controller.signal); }
        catch (error) { if (!controller.signal.aborted) return onError(error); }
      } });
      return () => controller.abort();
    } },
  }, { french: false, onAuthorized: token => authorized.push(token) }, { performance: { now: () => now } });
  const select = id => { screen.nodes().find(node => node.type === 'select').props.onChange({ target: { value: id } }); screen.render(); };
  return { ...screen, tasks, created, cancelled, authorized, select,
    async start() { await tasks[0].run(); screen.render(); select('phone-1'); screen.button('Request access').onClick(); await screen.flush(); },
    expire() { now += 246000; },
  };
}

test('dashboard discovers phones and installs authorization only after a successful claim', async () => {
  let status = 'pending';
  const screen = connectionPanel(async () => ({ status, token: status === 'approved' ? 'dashboard-token' : null }));
  await screen.start();
  assert.deepEqual(screen.created, [['phone-1', 'Walklin Web Dashboard']]);
  assert.match(screen.text(), /Phone 1/);
  assert.match(screen.text(), /Waiting for phone approval/);
  assert.doesNotMatch(screen.text(), /secret-not-for-display/);
  assert.equal(await screen.tasks[1].run(), true);
  assert.deepEqual(screen.authorized, []);
  status = 'approved';
  assert.equal(await screen.tasks[1].run(), false);
  screen.render();
  assert.deepEqual(screen.authorized, ['dashboard-token']);
  assert.match(screen.text(), /Access authorized/);
  screen.unmount();
});

test('dashboard reports rejected, expired and cancelled terminal states without granting access', async () => {
  for (const status of ['rejected', 'expired', 'cancelled']) {
    const screen = connectionPanel(async () => ({ status, token: null }));
    await screen.start();
    assert.equal(await screen.tasks[1].run(), false);
    screen.render();
    assert.match(screen.text(), new RegExp(`Request ${status}`));
    assert.equal(screen.button('Request access').disabled, false);
    assert.deepEqual(screen.authorized, []);
    screen.unmount();
  }
});

test('dashboard bounds transient polling failures and stops a one-time claim conflict', async () => {
  let failure = 503;
  const screen = connectionPanel(async () => { throw new ApiError(failure); });
  await screen.start();
  assert.equal(await screen.tasks[1].run(), 5000);
  screen.render();
  assert.match(screen.text(), /could not be confirmed/);
  failure = 409;
  assert.equal(await screen.tasks[1].run(), false);
  assert.deepEqual(screen.authorized, []);
  screen.unmount();
});

test('dashboard cancels an unreachable request after the bounded claim window', async () => {
  const screen = connectionPanel(async () => { throw new ApiError(503); });
  await screen.start();
  screen.expire();
  assert.equal(await screen.tasks[1].run(), false);
  screen.render();
  assert.match(screen.text(), /Request expired/);
  assert.deepEqual(screen.cancelled, ['request-1']);
  screen.unmount();
});

test('dashboard cancels stale requests on selection change or exit and ignores a late claim', async () => {
  for (const changed of [false, true]) {
    let settle;
    const screen = connectionPanel(() => new Promise(resolve => { settle = resolve; }));
    await screen.start();
    const claim = screen.tasks[1].run();
    if (changed) {
      screen.select('phone-2');
      assert.match(screen.text(), /Request closed in this browser/);
      assert.doesNotMatch(screen.text(), /Request cancelled/);
    } else screen.unmount();
    assert.equal(screen.tasks[1].controller.signal.aborted, true);
    assert.deepEqual(screen.cancelled, ['request-1']);
    settle({ status: 'approved', token: 'stale' });
    assert.equal(await claim, false);
    assert.deepEqual(screen.authorized, []);
    if (changed) screen.unmount();
  }
});

test('code-free dashboard transport uses private claim bodies and validates authorization', async () => {
  const calls = [], secret = 'test-private-claim-secret-'.repeat(2);
  let reply = { status: 'pending', credentials: null, link_id: null };
  const api = compile('web/src/services/dashboardConnection.ts', { './api': {
    async request(path, token, options) {
      calls.push({ path, token, options });
      if (path.endsWith('available-phones')) return { phones: [{ device_id: 'phone', device_name: 'Phone', session_active: false }] };
      if (path.endsWith('connection-requests')) return { request_id: 'request/one', status: 'pending', claim_secret: secret, expires_at: future() };
      return reply;
    },
  } });
  const signal = new AbortController().signal;
  assert.equal((await api.availablePhones(signal))[0].device_id, 'phone');
  const request = await api.createConnection('phone', 'Dashboard');
  assert.deepEqual(JSON.parse(calls[1].options.body), { mobile_device_id: 'phone', dashboard_name: 'Dashboard' });
  assert.equal((await api.claimConnection(request, signal)).token, null);
  const credentials = { access_token: 'dashboard-token', token_type: 'bearer', device_id: 'dashboard', expires_in_seconds: 60 };
  reply = { status: 'pending', credentials, link_id: 'link' };
  await assert.rejects(api.claimConnection(request, signal), /Invalid authorization response/);
  reply = { status: 'approved', credentials, link_id: 'link' };
  assert.equal((await api.claimConnection(request, signal)).token, 'dashboard-token');
  await api.cancelConnection(request);
  assert.ok(calls.every(call => call.token === '' && !call.path.includes(secret)));
  assert.equal(calls[2].path, '/dashboard/connection-requests/request%2Fone/claim');
  assert.equal(calls.at(-1).path, '/dashboard/connection-requests/request%2Fone/cancel');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { claim_secret: secret });
});

test('HTTP failures including wrong role are never success and never expose response secrets', async () => {
  const original = globalThis.fetch;
  try {
    for (const status of [400, 401, 403, 404, 409, 422, 429, 503]) {
      globalThis.fetch = async () => new Response(JSON.stringify({ detail: { code: 'safe_error', message: 'secret-do-not-display' } }), { status });
      await assert.rejects(linksApi.generateApproval('dashboard-only'), error => error instanceof ApiError && error.status === status && error.code === 'safe_error' && !error.message.includes('secret'));
    }
  } finally { globalThis.fetch = original; }
});

test('failed revocation retains the displayed authorization and reports failure', async () => {
  const screen = mobile({ revokeDashboard: async () => { throw new ApiError(503); } });
  await screen.open(); screen.button('Revoke access').onPress(); screen.calls.alerts[0][2][1].onPress(); await screen.flush();
  assert.match(screen.text(), /Browser label/); assert.match(screen.text(), /temporarily unavailable/); screen.unmount();
});

test('expiration, format validation and authorization filtering reject invalid candidates', () => {
  assert.equal(contract.remainingSeconds('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:00:01Z')), 0);
  assert.throws(() => contract.approvalCode('123456')); assert.throws(() => contract.parseRequest({ ...approval(), approval_code: 'not-code' }, true));
  assert.throws(() => contract.parseSession({ ...session, stream_state: 'invented' }));
  assert.deepEqual(contract.eligibleSessions([session], []), []);
  assert.equal(contract.chooseSession([session], ''), 'session');
  assert.equal(contract.chooseSession([session, { ...session, session_id: 'two' }], ''), '');
});

test('serial polling never overlaps, aborts on disposal, stops at terminal status and honors backoff', async () => {
  let resolve, calls = 0;
  const stop = poll(async signal => { calls++; await new Promise(done => { resolve = done; }); assert.equal(signal.aborted, true); }, () => false, 1);
  await new Promise(done => setTimeout(done, 8)); assert.equal(calls, 1); stop(); resolve(); await tick(); assert.equal(calls, 1);
  let terminal = 0; const stopTerminal = poll(async () => { terminal++; return false; }, () => false, 1);
  await new Promise(done => setTimeout(done, 8)); assert.equal(terminal, 1); stopTerminal();
  let retries = 0; const stopRetry = poll(async () => { retries++; throw new ApiError(429); }, () => 1000, 1);
  await new Promise(done => setTimeout(done, 8)); assert.equal(retries, 1); stopRetry();
});

test('web navigation exposes the active destination and settings persist only local choices', () => {
  const translations = compile('web/src/constants/translations.ts', {}).translations;
  const navigated = [];
  const sidebar = harness('web/src/components/Sidebar.tsx', {}, { activePage: 'Device Linking', t: translations.en, onNavigate: page => navigated.push(page) });
  const active = sidebar.nodes().filter(node => node.props?.['aria-current'] === 'page');
  assert.equal(active.length, 1); assert.match(sidebar.text(), /Phones/);
  assert.equal(sidebar.nodes().filter(node => node.type === 'button').length, 3, 'camera, phones, and settings are the only primary destinations');
  assert.ok(sidebar.nodes().filter(node => node.type === 'button').every(node => node.props['aria-label']));
  sidebar.button('↔Phones').onClick(); assert.deepEqual(navigated, ['Device Linking']); sidebar.unmount();
  const changes = [];
  const settings = harness('web/src/pages/SettingsPage.tsx', {}, { language: 'en', t: translations.en, reducedMotion: false, onMotionChange: value => changes.push(value), onLanguageChange: value => changes.push(value) });
  settings.nodes().find(node => node.type === 'input').props.onChange({ target: { checked: true } });
  settings.nodes().find(node => node.type === 'select').props.onChange({ target: { value: 'fr' } });
  assert.deepEqual(changes, [true, 'fr']); assert.match(settings.text(), /Check the backend/); settings.unmount();
});

test('camera-first dashboard summarizes backend, phone approval, and camera session without redundant actions', () => {
  const translations = compile('web/src/constants/translations.ts', {}).translations;
  const screen = harness('web/src/pages/DashboardPage.tsx', {
    '../components/StatusCard': { __esModule: true, default: 'StatusCard' },
  }, { t: translations.en, paired: false, backendStatus: 'online' });
  const cards = screen.nodes().filter(node => node.type === 'StatusCard');
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map(card => card.props.status), ['Connected', 'Connect a phone to begin', 'No active camera session']);
  assert.equal(screen.nodes().some(node => node.type === 'button'), false, 'the camera view owns the single contextual primary action');
  screen.update({ backendStatus: 'offline' });
  assert.equal(screen.nodes().filter(node => node.type === 'StatusCard')[0].props.status, 'Unavailable');
  screen.unmount();
});

test('mobile focus refresh uses the newest token after an older request releases the lock', async () => {
  const calls = []; let finish;
  const screen = mobile({ listDashboards: token => { calls.push(token); return calls.length === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve([dashboard]); } });
  await tick(); screen.update({ token: 'replacement-mobile' }); await screen.flush();
  finish([]); await screen.flush();
  assert.deepEqual(calls, ['mobile-only', 'replacement-mobile']); assert.match(screen.text(), /Browser label/); screen.unmount();
});

test('mobile immediately unmounted linking screen never starts its deferred refresh', async () => {
  const screen = mobile(); screen.unmount(); await tick(); assert.equal(screen.calls.list, 0);
});

test('browser page cache restoration closes old media and creates one fresh authorized viewer', async () => {
  const events = new Map();
  const screen = browser({}, { window: { addEventListener: (type, fn) => events.set(type, fn), removeEventListener: type => events.delete(type) } });
  await screen.flush(); const viewer = screen.viewers[0];
  const badge = () => screen.nodes().find(node => String(node.props?.className).startsWith('session-badge'));
  viewer.config.onState('connected'); screen.nodes().find(node => node.type === 'video').props.onPlaying(); await screen.flush(); assert.equal(badge().props.children, 'LIVE');
  events.get('pagehide')(); await screen.flush(); assert.equal(viewer.closed, true); assert.equal(screen.media.srcObject, null); assert.equal(badge().props.children, 'Connection closed');
  events.get('pageshow')({ persisted: true }); await screen.flush(); assert.equal(screen.viewers.length, 2);
  events.get('pageshow')({ persisted: false }); await screen.flush(); assert.equal(screen.viewers.length, 2);
  screen.unmount(); assert.equal(events.size, 0); assert.equal(screen.viewers[1].closed, true);
});

test('a revocation confirmation from an unmounted phone screen never sends a request', async () => {
  const screen = mobile(); await screen.open(); screen.button('Revoke access').onPress();
  const confirm = screen.calls.alerts[0][2][1].onPress; screen.unmount(); confirm(); await tick();
  assert.equal(screen.calls.revoke, 0);
});
