import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../node_modules/typescript/lib/typescript.js';

function load(file, imports = {}) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => { assert.ok(key in imports, key); return imports[key]; } });
  return exports;
}

const alert = (id, text = `alert ${id}`) => ({ alert_id: id, label: 'chair', text, language: 'en', confidence: 0.8, area_ratio: 0.2, proximity: 'near', created_at: '', source_frame_captured_at: null });

test('proactive alerts poll the owning session with a cursor', async () => {
  const calls = [];
  const api = load('services/proactiveAlerts.ts', { './walklinApi': { apiRequest: async (...args) => { calls.push(args); return { alerts: [] }; } } });
  await api.getProactiveAlerts('s/1', 'token', 7.9);
  assert.equal(calls[0][0], '/sessions/s%2F1/alerts?after=7');
  assert.equal(calls[0][2], 'token');
});

test('only the newest unspoken alert is spoken', () => {
  const api = load('services/proactiveAlerts.ts', { './walklinApi': { apiRequest: async () => ({}) } });
  assert.equal(api.nextAlertToSpeak([], 0), null);
  assert.equal(api.nextAlertToSpeak([alert(1), alert(2)], 0).alert_id, 2);
  assert.equal(api.nextAlertToSpeak([alert(1), alert(2)], 2), null);
});
