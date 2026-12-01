import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageFromHash, routes } from '../web/src/services/navigation.ts';
import { watchBackend } from '../web/src/services/health.ts';

test('web deep links resolve every destination and reject unknown fragments', () => {
  for (const [page, hash] of Object.entries(routes)) {
    assert.equal(pageFromHash(hash), page === 'Live Session' ? 'Dashboard' : page);
  }
  assert.equal(pageFromHash('#live'), 'Dashboard', 'the previous live route remains an alias for the camera-first dashboard');
  assert.equal(pageFromHash('#unknown'), 'Dashboard');
  assert.equal(pageFromHash(''), 'Dashboard');
});

test('backend health checks the real endpoint without credentials', async () => {
  const states = [];
  const dispose = watchBackend(state => states.push(state), async (path, token, options) => {
    assert.equal(path, '/health'); assert.equal(token, ''); assert.ok(options.signal);
    return { status: 'ok' };
  });
  await new Promise(resolve => setImmediate(resolve)); dispose();
  assert.deepEqual(states, ['checking', 'online']);
});

test('backend health failure is offline and late unmounted results are ignored', async () => {
  const states = [];
  let finish;
  const dispose = watchBackend(state => states.push(state), () => new Promise(resolve => { finish = resolve; }));
  dispose(); finish({ status: 'ok' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states, ['checking']);
  const stop = watchBackend(state => states.push(state), async () => { throw new Error('offline'); });
  await new Promise(resolve => setImmediate(resolve)); stop();
  assert.deepEqual(states, ['checking', 'checking', 'offline']);
});
