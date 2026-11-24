import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveApiBaseUrl } from '../src/services/api.ts';
import { chooseSession, eligibleSessions } from '../src/services/linkContract.ts';

test('production accepts HTTPS and same-origin API deployment', () => {
  assert.equal(resolveApiBaseUrl(undefined, true), '/api/v1');
  assert.equal(resolveApiBaseUrl('https://walklin.example/api/v1/', true), 'https://walklin.example/api/v1');
  assert.throws(() => resolveApiBaseUrl('http://walklin.example/api/v1', true), /HTTPS/);
  assert.throws(() => resolveApiBaseUrl('https://user:secret@walklin.example/api/v1', true));
});

test('session selection excludes unready and revoked publishers', () => {
  const ready = { session_id: 'ready', link_id: 'approved', stream_state: 'ready' };
  const sessions = [
    ready,
    { ...ready, session_id: 'unready', stream_state: 'waiting_for_publisher' },
    { ...ready, session_id: 'revoked', link_id: 'revoked' },
  ];
  const phones = [{ link_id: 'approved', status: 'active' }, { link_id: 'revoked', status: 'revoked' }];
  const available = eligibleSessions(sessions, phones);
  assert.deepEqual(available, [ready]);
  assert.equal(chooseSession(available, ''), 'ready');
});
