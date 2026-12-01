import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { BackendSwitchBlockedError, createBackendConnection, resolveApiBaseUrl } from '../src/services/apiConfig.ts';

const first = 'http://192.168.1.25:8000/api/v1';
const second = 'https://another.example/prefix/api/v1';
const health = { service: 'walklin-backend', status: 'ok', version: '1.0.0' };
const response = (data, status = 200) => ({ ok: true, status, text: async () => JSON.stringify(data) });

function storage(saved = null) {
  return {
    getItem: async () => saved,
    setItem: async (_, value) => { saved = value; },
  };
}

function adapter(connection, fetch, timers = {}) {
  const source = readFileSync(new URL('../src/services/walklinApi.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, AbortController, FormData, setTimeout, clearTimeout, ...timers,
    require: name => ({
      './apiConfig': { backendConnection: connection, resolveApiBaseUrl },
      'expo-file-system': {},
      'expo/fetch': { fetch },
    })[name],
  });
  return exports;
}

test('initialization gates requests and loads saved, bundled or unconfigured state', async () => {
  for (const [saved, bundled, expected] of [
    [null, first, first], [null, undefined, null], [second + '/', first, second],
    ['corrupt', first, first], ['corrupt', 'http://public.example/api/v1', null],
  ]) {
    const connection = createBackendConnection(bundled);
    assert.throws(connection.getUrl);
    assert.equal(connection.getSnapshot().ready, false);
    await connection.initialize(storage(saved));
    assert.equal(connection.getSnapshot().ready, true);
    assert.equal(connection.getSnapshot().url, expected);
  }
});

test('normalizes URLs and limits cleartext to explicit private IPv4 literals', () => {
  for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.15.1']) {
    assert.equal(resolveApiBaseUrl(` http://${host}:8000/api/v1/// `), `http://${host}:8000/api/v1`);
  }
  assert.equal(resolveApiBaseUrl(second), second);
  for (const invalid of ['http://public.example/api/v1', 'http://172.32.1.1/api/v1', 'http://10.1/api/v1',
    'http://012.0.0.1/api/v1', 'http://127.0.0.1/api/v1', 'https://user:password@host/api/v1',
    'https://user@host/api/v1', 'https://@host/api/v1', 'https://host/api/v1?token=secret',
    'https://host/api/v1?', 'https://host/api/v1#', 'https://host/api/v2', 'https:/host/api/v1',
    'https://host:99999/api/v1', 'file:///api/v1', '']) {
    assert.throws(() => resolveApiBaseUrl(invalid), { name: 'ApiConfigurationError' }, invalid);
  }
});

test('saved address survives restart and same normalized address preserves credentials', async () => {
  const disk = storage();
  const connection = createBackendConnection(first);
  await connection.initialize(disk);
  assert.equal(connection.authorize('token', connection.getSignal()), true);
  await connection.save(` ${first}/ `, disk, () => true, () => assert.fail('unexpected reset'));
  assert.doesNotThrow(() => connection.beginRequest('token', false));
  await connection.save(second, disk, () => true, () => {});
  const restarted = createBackendConnection(first);
  await restarted.initialize(disk);
  assert.equal(restarted.getUrl(), second);
  assert.throws(() => restarted.beginRequest('token', false));
});

test('active session, sensitive requests and concurrent saves prevent a switch', async () => {
  const disk = storage();
  const connection = createBackendConnection(first);
  await connection.initialize(disk);
  const reset = () => assert.fail('unexpected reset');
  await assert.rejects(connection.save(second, disk, () => false, reset), BackendSwitchBlockedError);
  const request = connection.beginRequest(undefined, true);
  await assert.rejects(connection.save(second, disk, () => true, reset), BackendSwitchBlockedError);
  request.finish();
  let finish;
  const failedSave = connection.save(second, { setItem: () => new Promise((_, reject) => { finish = reject; }) }, () => true, reset);
  await assert.rejects(connection.save(second, disk, () => true, reset), BackendSwitchBlockedError);
  assert.throws(() => connection.beginRequest(undefined, false), BackendSwitchBlockedError);
  finish(new Error('disk offline'));
  await assert.rejects(failedSave, /disk offline/);
  assert.equal(connection.getUrl(), first);
});

test('candidate health validates the contract without credentials, redirects or settings changes', async () => {
  const disk = storage(first);
  const connection = createBackendConnection();
  await connection.initialize(disk);
  connection.authorize('old-token', connection.getSignal());
  const calls = [];
  let fetchResult = response(health);
  const api = adapter(connection, async (url, options) => { calls.push([url, options]); return fetchResult; });
  assert.deepEqual({ ...await api.testBackendConnection(second) }, health);
  assert.equal(calls[0][0], second + '/health');
  assert.equal(calls[0][1].headers.Authorization, undefined);
  assert.equal(calls[0][1].credentials, 'omit');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(connection.getUrl(), first);
  await assert.rejects(api.testBackendConnection('http://public.example/api/v1'));
  assert.equal(calls.length, 1);
  fetchResult = response({ ...health, service: 'other' });
  await assert.rejects(api.testBackendConnection(second), /Unexpected Walklin health/);
  fetchResult = { ...response(null), status: 503, ok: false };
  await assert.rejects(api.testBackendConnection(second), /HTTP 503/);
});

test('candidate timeout covers stalled network and response body', async () => {
  for (const fetch of [() => new Promise(() => {}), async () => ({ text: () => new Promise(() => {}) })]) {
    const api = adapter(createBackendConnection(), fetch, {
      setTimeout: (callback, delay) => { assert.equal(delay, 5000); return setTimeout(callback, 0); },
    });
    await assert.rejects(api.testBackendConnection(second), api.RequestTimeoutError);
  }
});

test('a switch aborts in-flight reads, rejects old tokens and sends shared transport requests to the new backend', async () => {
  const disk = storage(first);
  const connection = createBackendConnection();
  await connection.initialize(disk);
  const calls = [];
  let resolveOld;
  const api = adapter(connection, async (url, options) => {
    calls.push([url, options]);
    if (url.startsWith(first) && url.endsWith('/health')) return new Promise(resolve => { resolveOld = resolve; });
    if (url.endsWith('/pairing/mobile/auto-enroll')) return response({
      access_token: url.startsWith(first) ? 'old' : 'new',
      token_type: 'bearer', expires_in_seconds: 3600, device_id: 'device',
    }, 201);
    if (url.endsWith('/webrtc/offer')) return response({ type: 'answer', sdp: 'remote' });
    if (url.endsWith('/health')) return response(health);
    return response({ session_id: 'session' });
  });
  const previous = await api.autoEnrollMobile();
  const stale = api.checkBackend();
  const cancelled = assert.rejects(stale, api.RequestCancelledError);
  await connection.save(second, disk, () => true, () => {});
  assert.equal(calls[1][1].signal.aborted, true);
  resolveOld(response(health));
  await cancelled;
  await assert.rejects(api.createSession(previous, 'en'), /Pair this phone/);
  assert.equal(calls.length, 2);
  await api.checkBackend();
  const next = await api.autoEnrollMobile();
  await api.createSession(next, 'fr');
  await api.sendWebRTCOffer('session', next.access_token, 'local');
  await api.endSession('session', next.access_token);
  await Promise.all(['/sessions/session/ask', '/sessions/session/transcribe', '/sessions/session/ocr',
    '/webrtc/sessions/session/stats', '/mobile/dashboard-links'].map(path => api.apiRequest(path, {}, next.access_token)));
  assert.ok(calls.slice(2).every(([url]) => url.startsWith(second + '/')));
  assert.ok(calls.slice(4).every(([, options]) => options.headers.Authorization === 'Bearer new'));
});
