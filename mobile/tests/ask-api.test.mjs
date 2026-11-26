import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function loadAdapter(response, status = 200) {
  const source = readFileSync(new URL('../src/services/walklinApi.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [];
  class File {}
  const exports = {};
  const lifetime = new AbortController();
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: status < 400, status, text: async () => JSON.stringify(response) };
  };
  vm.runInNewContext(compiled, {
    exports, __DEV__: true, process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://api.walklin.test/api/v1' } },
    require: key => ({
      './apiConfig': { backendConnection: {
        getUrl: () => 'https://api.walklin.test/api/v1',
        beginRequest: () => ({ signal: lifetime.signal, finish() {} }),
      } },
      'expo-file-system': { File },
      'expo/fetch': { fetch },
    })[key],
    setTimeout, clearTimeout, AbortController, URL, FormData,
  });
  return { ask: exports.askWalklin, isInactiveSessionError: exports.isInactiveSessionError, calls };
}
const response = {
  request_id: 'request-1', session_id: 'session/a', question: 'What is there?', answer: 'A cup.', language: 'en',
  capability: 'object_detection', provider: 'local_yolo', uncertainty: 'detections', cloud_used: false,
  processing_ms: 12.5, source_frame_captured_at: '2026-01-01T12:00:00Z',
};

test('unified Ask adapter posts exact authenticated contract and preserves all response metadata', async () => {
  const { ask, calls } = loadAdapter(response);
  const result = await ask('session/a', 'phone-token', '  What is there?  ', false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.walklin.test/api/v1/sessions/session%2Fa/ask');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer phone-token');
  assert.deepEqual(JSON.parse(calls[0].options.body), { question: 'What is there?', cloud_consent: false });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), response);
});

test('unified Ask adapter sends one-time explicit cloud consent only when true', async () => {
  const { ask, calls } = loadAdapter(response);
  await ask('session/a', 'phone-token', 'What is there?', true);
  assert.deepEqual(JSON.parse(calls[0].options.body), { question: 'What is there?', cloud_consent: true });
});

test('unified Ask adapter rejects invalid input and malformed or cross-session responses', async () => {
  const invalid = loadAdapter(response);
  await assert.rejects(invalid.ask('session/a', 'token', '  '));
  assert.equal(invalid.calls.length, 0);
  const malformed = loadAdapter({ ...response, session_id: 'another-session' });
  await assert.rejects(malformed.ask('session/a', 'token', 'What is there?'), /invalid Ask Walklin response/);
});

test('Ask route 404 is distinct from explicit session errors and sends no fallback request', async () => {
  for (const [status, detail, code, inactive] of [
    [404, 'Not Found', 'ask_unavailable', false],
    [404, 'Session not found', 'session_not_found', true],
    [409, 'Session has ended', 'session_ended', true],
    [409, { code: 'session_ended' }, 'session_ended', true],
    [409, 'No sampled camera frame is available', 'no_frame', false],
    [401, 'Session has ended', 'session_ended', false],
    [403, 'Session not found', 'session_not_found', false],
  ]) {
    const adapter = loadAdapter({ detail }, status);
    await assert.rejects(adapter.ask('session/a', 'token', 'What is there?'), error => {
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(adapter.isInactiveSessionError(error), inactive);
      return true;
    });
    assert.equal(adapter.calls.length, 1);
    assert.match(adapter.calls[0].url, /\/ask$/);
  }
});


