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
  const jsx = (type, props) => typeof type === 'function' && type.name === 'LinkButton' ? type(props) : ({ type, props });
  const intervals = new Map(); let intervalId = 0;
  const component = compile(file, { ...imports, react, 'react/jsx-runtime': { jsx, jsxs: jsx } }, {
    setInterval: fn => { intervals.set(++intervalId, fn); return intervalId; }, clearInterval: id => intervals.delete(id), ...globals,
  }).default;
  function nodes(node = tree) {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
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
    '../constants/theme': mobileTheme, '../constants/copy': mobileCopy,
  }, { token: 'mobile-only', french: false, onAuthLost() { calls.authLost = true; } });
  async function open() { await screen.flush(); }
  async function enter() { const input = screen.nodes().find(node => node.type === 'TextInput'); input.props.onChangeText('12345678'); screen.render(); await screen.button('Preview request').onPress(); await screen.flush(); }
  return { ...screen, calls, open, enter };
}

test('mobile previews before explicit approval, disables duplicates and refreshes links', async () => {
  const screen = mobile(); await screen.open(); await screen.enter();
  assert.equal(screen.calls.preview, 1); assert.equal(screen.calls.approve, 0);
  assert.match(screen.text(), /self-declared/);
  const approve = screen.button('Approve this dashboard').onPress;
  approve(); approve(); await screen.flush();
  assert.equal(screen.calls.approve, 1); assert.equal(screen.calls.list, 2);
  assert.match(screen.text(), /Dashboard approved/); screen.unmount();
});

test('mobile cancel never approves; expired preview disables approval', async () => {
  const screen = mobile({ previewDashboard: async () => ({ ...preview(), expires_at: '2000-01-01T00:00:00Z' }) });
  await screen.open(); await screen.enter();
  assert.equal(screen.button('Approve this dashboard').disabled, true);
  screen.button('Cancel without approving').onPress(); screen.render();
  assert.equal(screen.calls.approve, 0); assert.ok(screen.button('Preview request')); screen.unmount();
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
  const props = { language: 'en', dashboardToken: 'dashboard-only', onTokenChange(value) { props.dashboardToken = value; }, t: {} };
  const screen = harness('web/src/pages/LiveSessionPage.tsx', {
    '../services/viewer': { createViewer: config => { const viewer = { config, closed: false, start: async () => { config.onState('connecting'); }, close() { this.closed = true; } }; viewers.push(viewer); return viewer; } },
    '../services/api': { ApiError, errorFeedback: () => 'Safe error' },
    '../services/dashboardLinks': { linkedPhones: async () => [phone], activeSessions: async () => [session], ...options },
    '../services/linkContract': contract,
    '../services/polling': { poll: (task, onError) => { const controller = new AbortController(); const item = { controller, async run() { try { await task(controller.signal); } catch (error) { onError(error); } } }; tasks.push(item); void item.run(); return () => controller.abort(); } },
    '../components/DeviceLinking': { default: 'DeviceLinking' },
  }, props, { media, ...globals });
  return { ...screen, viewers, tasks, media };
}

test('dashboard discovers one ready authorized session and opens exactly one viewer across polls', async () => {
  const screen = browser(); await screen.flush();
  assert.equal(screen.viewers.length, 1); assert.equal(screen.viewers[0].config.token, 'dashboard-only');
  await screen.tasks[0].run(); await screen.flush(); assert.equal(screen.viewers.length, 1);
  screen.unmount(); assert.equal(screen.viewers[0].closed, true);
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
  screen.button('Retry connection').onClick(); await screen.flush(); assert.equal(screen.viewers.length, 2);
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

test('manual diagnostics edits a draft without requests and applies a token only on confirmation', async () => {
  const received = [];
  const screen = browser({ linkedPhones: async token => { received.push(token); return [phone]; } }); await screen.flush();
  for (const value of ['n', 'ne', 'new-dashboard-token']) {
    screen.nodes().find(node => node.type === 'input' && node.props.type === 'password').props.onChange({ target: { value } });
    await screen.flush();
    assert.equal(screen.props.dashboardToken, 'dashboard-only'); assert.equal(received.length, 1);
    assert.equal(screen.viewers[0].closed, false);
  }
  screen.button('Apply dashboard token').onClick(); await screen.flush();
  assert.equal(screen.props.dashboardToken, 'new-dashboard-token'); assert.equal(screen.viewers[0].closed, true);
  assert.deepEqual(received, ['dashboard-only', 'new-dashboard-token']);
  assert.equal(screen.nodes().find(node => node.type === 'input' && node.props.type === 'password').props.value, '');
  screen.unmount();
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

test('dashboard code UI detects approval, stops polling, and permits renewal after local expiry', async () => {
  const tasks = []; let result = approval(), status = 'pending', requests = 0;
  const screen = harness('web/src/components/DeviceLinking.tsx', {
    '../services/api': { ApiError, errorFeedback: () => 'Safe error' },
    '../services/dashboardLinks': { generateApproval: async () => { requests++; return result; }, approvalStatus: async () => ({ ...result, status }) },
    '../services/linkContract': contract,
    '../services/polling': { poll: task => { const controller = new AbortController(); tasks.push({ controller, run: () => task(controller.signal) }); return () => controller.abort(); } },
  }, { token: 'dashboard-only', french: false, onAuthLost() {} });
  screen.button('Generate approval code').onClick(); await screen.flush();
  assert.equal(requests, 1); assert.match(screen.text(), /1234 5678/); assert.equal(tasks.length, 1);
  status = 'approved'; assert.equal(await tasks[0].run(), false); await screen.flush();
  assert.match(screen.text(), /Authorized/); assert.equal(tasks[0].controller.signal.aborted, true);
  status = 'expired'; result = { ...approval(), expires_at: '2000-01-01T00:00:00Z' };
  screen.button('Generate approval code').onClick(); await screen.flush();
  assert.match(screen.text(), /Code expired/); assert.equal(screen.button('Generate approval code').disabled, false); screen.unmount();
});

function approvalPanel(statusHandler) {
  let now = Date.now(), generated = 0;
  const timers = new Map(), polls = [], requests = [];
  let timerId = 0;
  class Clock extends Date { static now() { return now; } }
  const screen = harness('web/src/components/DeviceLinking.tsx', {
    '../services/api': { ApiError, errorFeedback: () => 'Safe error' },
    '../services/dashboardLinks': {
      generateApproval: async () => ({ ...approval(), request_id: `request-${++generated}`, expires_at: new Date(now + 1000).toISOString() }),
      approvalStatus: (token, id, signal) => { requests.push({ token, id, signal }); return statusHandler(id, signal); },
    },
    '../services/linkContract': contract,
    '../services/polling': { poll: task => { const controller = new AbortController(); polls.push({ controller, run: () => task(controller.signal) }); return () => controller.abort(); } },
  }, { token: 'dashboard-only', french: false, onAuthLost() {} }, {
    Date: Clock,
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  return { ...screen, requests, timers, polls,
    async generate() { screen.button('Generate approval code').onClick(); await screen.flush(); },
    async expire() { now += 1001; for (const update of screen.intervals.values()) update(); await screen.flush(); },
  };
}

test('approval at the deadline is reconciled once, hides the code and accepts authoritative approved link_id', async () => {
  let resolve;
  const screen = approvalPanel(() => new Promise(done => { resolve = done; }));
  await screen.generate(); assert.match(screen.text(), /1234 5678/);
  await screen.expire(); assert.doesNotMatch(screen.text(), /1234 5678/); assert.match(screen.text(), /Checking final approval/);
  assert.equal(screen.polls[0].controller.signal.aborted, true); assert.equal(screen.requests.length, 1);
  resolve({ request_id: 'request-1', status: 'approved', expires_at: future(), link_id: 'link' }); await screen.flush();
  assert.match(screen.text(), /Authorized/); assert.equal(screen.timers.size, 0);
  await screen.expire(); assert.equal(screen.requests.length, 1); screen.unmount();
});

test('final approval timeout is bounded to five seconds and ignores late approved responses', async () => {
  let resolve;
  const screen = approvalPanel(() => new Promise(done => { resolve = done; }));
  await screen.generate(); await screen.expire();
  const timeout = [...screen.timers.values()][0]; assert.equal(timeout.delay, 5000); timeout.fn(); await screen.flush();
  assert.equal(screen.requests[0].signal.aborted, true); assert.match(screen.text(), /could not be confirmed/);
  resolve({ request_id: 'request-1', status: 'approved', expires_at: future(), link_id: 'link' }); await screen.flush();
  assert.doesNotMatch(screen.text(), /Authorized/); assert.equal(screen.requests.length, 1); screen.unmount();
});

test('final pending, expired, cancelled and failed checks terminate without further polling', async () => {
  for (const status of ['pending', 'expired', 'cancelled', 'failure']) {
    const screen = approvalPanel(async id => {
      if (status === 'failure') throw new ApiError(503);
      return { request_id: id, status, expires_at: future() };
    });
    await screen.generate(); await screen.expire(); await screen.expire();
    assert.equal(screen.requests.length, 1); assert.equal(screen.polls.length, 1); assert.equal(screen.timers.size, 0);
    assert.doesNotMatch(screen.text(), /Checking final approval/);
    assert.match(screen.text(), status === 'cancelled' ? /Cancelled/ : /Code expired/); screen.unmount();
  }
});

test('final reconciliation is cancelled on unmount and cannot overwrite a newly generated request', async () => {
  for (const regenerate of [false, true]) {
    let resolve;
    const screen = approvalPanel(() => new Promise(done => { resolve = done; }));
    await screen.generate(); await screen.expire();
    if (regenerate) await screen.generate(); else screen.unmount();
    assert.equal(screen.requests[0].signal.aborted, true);
    resolve({ request_id: 'request-1', status: 'approved', expires_at: future(), link_id: 'link' });
    if (regenerate) { await screen.flush(); assert.match(screen.text(), /Awaiting approval/); assert.doesNotMatch(screen.text(), /Authorized/); screen.unmount(); }
    else await tick();
  }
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
  assert.equal(active.length, 1); assert.match(sidebar.text(), /Device Linking/);
  sidebar.button('↔Device Linking').onClick(); assert.deepEqual(navigated, ['Device Linking']); sidebar.unmount();
  const changes = [];
  const settings = harness('web/src/pages/SettingsPage.tsx', {}, { language: 'en', t: translations.en, reducedMotion: false, onMotionChange: value => changes.push(value), onLanguageChange: value => changes.push(value) });
  settings.nodes().find(node => node.type === 'input').props.onChange({ target: { checked: true } });
  settings.nodes().find(node => node.type === 'select').props.onChange({ target: { value: 'fr' } });
  assert.deepEqual(changes, [true, 'fr']); assert.match(settings.text(), /Check the backend/); settings.unmount();
});

test('dashboard overview distinguishes backend reachability from pairing and offers linking', () => {
  const translations = compile('web/src/constants/translations.ts', {}).translations;
  let linking = 0;
  const screen = harness('web/src/pages/DashboardPage.tsx', {
    '../services/api': { request() { throw new Error('Unexpected request'); }, errorFeedback: () => 'Error' },
    '../components/StatusCard': { __esModule: true, default: 'StatusCard' },
  }, { t: translations.en, language: 'en', paired: false, backendStatus: 'online', onPaired() {}, onOpenLiveSession() {}, onOpenLinking: () => linking++ });
  const card = screen.nodes().find(node => node.type === 'StatusCard'); assert.equal(card.props.status, 'Connected');
  screen.button('Link your phone').onClick(); assert.equal(linking, 1);
  assert.equal(screen.button('Pair browser').disabled, true);
  screen.update({ backendStatus: 'offline' }); assert.equal(screen.nodes().find(node => node.type === 'StatusCard').props.status, 'Unavailable');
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
  viewer.config.onState('connected'); screen.nodes().find(node => node.type === 'video').props.onPlaying(); await screen.flush(); assert.equal(screen.nodes().find(node => node.props?.className === 'session-badge').props.children, 'LIVE');
  events.get('pagehide')(); await screen.flush(); assert.equal(viewer.closed, true); assert.equal(screen.media.srcObject, null); assert.equal(screen.nodes().find(node => node.props?.className === 'session-badge').props.children, 'Connection closed');
  events.get('pageshow')({ persisted: true }); await screen.flush(); assert.equal(screen.viewers.length, 2);
  events.get('pageshow')({ persisted: false }); await screen.flush(); assert.equal(screen.viewers.length, 2);
  screen.unmount(); assert.equal(events.size, 0); assert.equal(screen.viewers[1].closed, true);
});

test('a revocation confirmation from an unmounted phone screen never sends a request', async () => {
  const screen = mobile(); await screen.open(); screen.button('Revoke access').onPress();
  const confirm = screen.calls.alerts[0][2][1].onPress; screen.unmount(); confirm(); await tick();
  assert.equal(screen.calls.revoke, 0);
});
