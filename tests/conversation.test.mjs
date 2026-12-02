import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversation, isHistoricalQuestion } from '../mobile/src/services/conversation.ts';
import { createWakeController } from '../mobile/src/services/wakeWord.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('historical speech routing skips the fresh-frame wait', () => {
  assert.equal(isHistoricalQuestion('What was written on the garbage bin?'), true);
  assert.equal(isHistoricalQuestion('What did was written on the garbage bin?'), true);
  assert.equal(isHistoricalQuestion("Qu'est-ce que j'ai vu avant ?"), true);
  assert.equal(isHistoricalQuestion('What is written on the bin now?'), false);
});

function setup(overrides = {}, reportTiming) {
  let time = 0;
  let level = -15;
  let sessionReady = true;
  let recording = false;
  let wakeId;
  let state;
  let wake;
  const calls = [];
  const phases = [];
  const recorder = {
    status: () => ({ isRecording: recording, durationMillis: time, metering: level }),
    async finish() { recording = false; calls.push('finish'); return 'file:///current.m4a'; },
    async cancel() { recording = false; calls.push('discard'); },
  };
  const operations = {
    async transcribe(uri) { calls.push(['transcribe', uri]); return { text: ' What text can you read? ' }; },
    async ask(question) { calls.push(['ask', question]); return { answer: 'WALKLIN TEST', language: 'en' }; },
    async speak(answer) { calls.push(['speak', answer.answer]); return true; },
    ...overrides,
  };
  const flow = createConversation({
    ready: () => sessionReady,
    canArm: () => wake.snapshot().phase === 'idle' && wake.snapshot().released && !recording,
    arm: () => { void wake.start(); },
    publish: value => { state = value; phases.push(value.phase); },
    classify: error => error.message,
    now: () => time,
    reportTiming,
  });
  wake = createWakeController({
    engine: {
      isAvailable: () => true,
      async start(id) { wakeId = id; calls.push('arm'); },
      async stop() { calls.push('wake release'); },
      addListener: () => ({ remove() {} }),
    },
    eligibility: () => sessionReady && !recording ? 'ready' : 'busy',
    canRecord: () => sessionReady && !recording,
    async record(release, current, triggeredByWake) {
      assert.equal(await release(), true);
      assert.equal(current(), true);
      assert.equal(triggeredByWake, true);
      calls.push('record');
      recording = true;
      return flow.begin(recorder, operations);
    },
    publish() {},
  });
  return {
    flow, calls, phases,
    get state() { return state; },
    async detect() {
      flow.tick();
      await flush();
      const event = { runId: wakeId, kind: 'wake' };
      wake.onEvent(event);
      wake.onEvent(event);
      await flush();
    },
    advance(ms, db) { time += ms; level = db; flow.tick(); },
    async speakAndPause() {
      this.advance(200, -20);
      this.advance(200, -24);
      this.advance(1000, -65);
      assert.equal(state.phase, 'recording');
      this.advance(200, -65);
      await flush();
    },
    loseSession() { sessionReady = false; flow.tick(); },
  };
}

test('two consecutive turns release wake mic, finish on silence, ask once and rearm after native playback', async () => {
  const playback = Promise.withResolvers();
  const h = setup({ async speak(answer) {
    h.calls.push(['speak', answer.answer]);
    return playback.promise;
  } });
  await h.detect();
  await h.speakAndPause();
  assert.deepEqual(h.calls, ['arm', 'wake release', 'record', 'finish',
    ['transcribe', 'file:///current.m4a'], ['ask', 'What text can you read?'], ['speak', 'WALKLIN TEST']]);
  assert.equal(h.state.phase, 'speaking');
  assert.equal(h.state.answer.answer, 'WALKLIN TEST');
  h.advance(5000, -70);
  assert.equal(h.calls.filter(call => call === 'arm').length, 1);
  playback.resolve(true);
  await flush();
  h.advance(449, -70);
  assert.equal(h.calls.filter(call => call === 'arm').length, 1);
  h.advance(1, -70);
  await flush();
  await h.detect();
  await h.speakAndPause();
  assert.equal(h.calls.filter(call => call === 'arm').length, 2);
  assert.equal(h.calls.filter(call => Array.isArray(call) && call[0] === 'ask').length, 2);
  assert.equal(h.state.phase, 'idle');
});

test('initial silence discards the clip and empty or no-speech transcription never asks', async () => {
  const quiet = setup();
  await quiet.detect();
  quiet.advance(5600, -80);
  await flush();
  assert.deepEqual(quiet.calls, ['arm', 'wake release', 'record', 'discard']);
  assert.equal(quiet.state.issue, 'silence');
  quiet.advance(500, -80);
  await flush();
  assert.equal(quiet.calls.at(-1), 'arm');
  for (const result of [{ text: '  ' }, { text: 'Noise', status: 'no_speech' }]) {
    const h = setup({ async transcribe() { return result; } });
    await h.detect();
    await h.speakAndPause();
    assert.equal(h.state.issue, 'silence');
    assert.equal(h.calls.some(call => Array.isArray(call) && call[0] === 'ask'), false);
  }
});

test('lifecycle cancellation discards recording or aborts network and fences late answers', async () => {
  const recording = setup();
  await recording.detect();
  recording.loseSession();
  await flush();
  assert.equal(recording.calls.at(-1), 'discard');
  assert.equal(recording.state.phase, 'idle');
  const pending = Promise.withResolvers();
  let signal;
  const network = setup({ async ask(_, abortSignal) { signal = abortSignal; return pending.promise; } });
  await network.detect();
  await network.speakAndPause();
  assert.equal(network.state.phase, 'asking');
  network.loseSession();
  assert.ok(signal.aborted);
  pending.resolve({ answer: 'stale', language: 'en' });
  await flush();
  assert.equal(network.state.answer, null);
  assert.equal(network.state.phase, 'idle');
});

test('stale frames and service or timeout errors rearm without repeating a request', async () => {
  for (const issue of ['frame', 'service', 'timeout']) {
    let attempts = 0;
    const h = setup({ async ask() { attempts++; throw new Error(issue); } });
    await h.detect();
    await h.speakAndPause();
    assert.equal(h.state.issue, issue);
    h.advance(500, -70);
    await flush();
    assert.equal(h.calls.at(-1), 'arm');
    assert.equal(attempts, 1);
  }
});

test('interrupted playback retains the answer and recovers', async () => {
  const h = setup({ async speak() { return false; } });
  await h.detect();
  await h.speakAndPause();
  assert.equal(h.state.answer.answer, 'WALKLIN TEST');
  assert.equal(h.state.issue, 'playback');
  h.advance(500, -70);
  await flush();
  assert.equal(h.calls.at(-1), 'arm');
});

test('missing metering discards the clip and sustained speech still reaches the hard cap', async () => {
  const missing = setup();
  await missing.detect();
  missing.advance(5600, undefined);
  await flush();
  assert.equal(missing.state.issue, 'recording');
  assert.equal(missing.calls.at(-1), 'discard');

  const long = setup();
  await long.detect();
  for (let elapsed = 200; elapsed <= 25000; elapsed += 200) long.advance(200, -24);
  await flush();
  assert.equal(long.state.phase, 'idle');
  assert.equal(long.calls.filter(call => call === 'finish').length, 1);
});

test('separated noise spikes do not confirm the start of a question', async () => {
  const h = setup();
  await h.detect();
  h.advance(200, -22);
  h.advance(200, -70);
  h.advance(200, -22);
  h.advance(5000, -70);
  await flush();
  assert.equal(h.state.issue, 'silence');
  assert.equal(h.calls.at(-1), 'discard');
});

test('reports elapsed stages without recording the transcript or answer', async () => {
  const metrics = [];
  const h = setup({
    async transcribe() {
      h.advance(5000, -70);
      return { text: 'example question' };
    },
  }, value => metrics.push(value));
  await h.detect();
  await h.speakAndPause();
  h.advance(500, -70);
  await flush();
  assert.deepEqual(metrics.map(metric => metric.stage),
    ['recording', 'finishing', 'transcribing', 'asking', 'speaking', 'rearm']);
  assert.deepEqual(metrics[2], { stage: 'transcribing', elapsedMs: 5000, firstTurn: true });
  assert.equal(metrics.at(-1).elapsedMs, 500);
  assert.ok(!JSON.stringify(metrics).includes('example question'));
});

test('reset before recording cleanup keeps the old turn out of the replacement session', async () => {
  const h = setup();
  await h.detect();
  const resetAt = h.phases.length;
  h.flow.reset();
  await flush();
  assert.equal(h.state.phase, 'idle');
  assert.equal(h.state.question, '');
  assert.equal(h.state.answer, null);
  assert.ok(!h.phases.slice(resetAt).includes('finishing'));
});
