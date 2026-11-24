export type ConversationPhase = 'idle' | 'recording' | 'finishing' | 'transcribing' | 'asking' | 'speaking';
export type ConversationIssue = 'silence' | 'recording' | 'transcription' | 'frame' | 'question' | 'playback' | 'timeout' | 'authentication' | 'service';
type Answer = { answer: string; language: string };
export type ConversationState = {
  phase: ConversationPhase;
  issue: ConversationIssue | null;
  question: string;
  answer: Answer | null;
};
export const initialConversation: ConversationState = { phase: 'idle', issue: null, question: '', answer: null };

type Recorder = {
  status: () => { isRecording: boolean; durationMillis: number; metering?: number };
  finish: () => Promise<string | null | undefined>;
  cancel: () => Promise<void>;
};
type Session = {
  transcribe: (uri: string, signal: AbortSignal) => Promise<{ text: string; status?: string }>;
  ask: (question: string, signal: AbortSignal) => Promise<Answer>;
  speak: (answer: Answer, signal: AbortSignal) => Promise<boolean>;
};
type Options = {
  ready: () => boolean;
  canArm: () => boolean;
  arm: () => void;
  publish: (state: ConversationState) => void;
  classify: (error: unknown, phase: ConversationPhase) => ConversationIssue;
  now?: () => number;
  speech?: Partial<typeof speechDefaults>;
  reportTiming?: (metric: ConversationTiming) => void;
};

const speechDefaults = {
  thresholdDb: -42,
  startTimeoutMs: 5500,
  endSilenceMs: 1150,
  maxQuestionMs: 25000,
  maxOnsetGapMs: 500,
};
export type ConversationTiming = {
  stage: Exclude<ConversationPhase, 'idle'> | 'rearm';
  elapsedMs: number;
  firstTurn: boolean;
};
const REARM_DELAY_MS = 450;
type Decision = 'save' | 'silence' | 'cancel' | 'failed';

export function createConversation({
  ready, canArm, arm, publish, classify, now = Date.now, speech, reportTiming,
}: Options) {
  const detection = { ...speechDefaults, ...speech };
  let state = initialConversation;
  let turnCount = 0;
  let endedTurn: Turn | null = null;
  type Turn = {
    abort: AbortController;
    recorder: Recorder;
    startedAt: number;
    firstTurn: boolean;
    sampleTime: number;
    firstLoud: number | null;
    lastSpeech: number | null;
    decide: (decision: Decision) => void;
  };
  let turn: Turn | null = null;
  let rearmAt = 0;

  function update(patch: Partial<ConversationState>) {
    state = { ...state, ...patch };
    publish(state);
  }

  function cancel() {
    if (!turn) return;
    turn.abort.abort();
    turn.decide('cancel');
  }

  function reset() {
    cancel();
    endedTurn = null;
    update({ issue: null, question: '', answer: null });
  }

  function begin(recorder: Recorder, session: Session) {
    if (turn || !ready()) return false;
    let decide!: Turn['decide'];
    const decision = new Promise<Decision>(resolve => { decide = resolve; });
    const active: Turn = {
      abort: new AbortController(), recorder, startedAt: now(), firstTurn: ++turnCount === 1, sampleTime: -1, firstLoud: null, lastSpeech: null, decide,
    };
    turn = active;
    endedTurn = null;
    update({ ...initialConversation, phase: 'recording' });
    void run(active, session, decision);
    return true;
  }

  async function run(active: Turn, session: Session, decision: Promise<Decision>) {
    const signal = active.abort.signal;
    const current = () => !signal.aborted && ready();
    try {
      const outcome = await decision;
      let stageStarted = measure('recording', active.startedAt, active);
      if (current()) update({ phase: 'finishing' });
      if (outcome !== 'save' || !current()) {
        await active.recorder.cancel();
        if (current()) update({ issue: outcome === 'silence' ? 'silence' : 'recording' });
        return;
      }
      const uri = await active.recorder.finish();
      stageStarted = measure('finishing', stageStarted, active);
      if (!current()) return;
      if (!uri) { update({ issue: 'recording' }); return; }
      update({ phase: 'transcribing' });
      const transcript = await session.transcribe(uri, signal);
      stageStarted = measure('transcribing', stageStarted, active);
      if (!current()) return;
      const question = transcript.text.trim();
      if (!question || transcript.status === 'no_speech') { update({ issue: 'silence' }); return; }
      if (question.length > 300) { update({ issue: 'question' }); return; }
      update({ phase: 'asking', question });
      const answer = await session.ask(question, signal);
      stageStarted = measure('asking', stageStarted, active);
      if (!current()) return;
      if (!answer.answer.trim()) { update({ issue: 'question' }); return; }
      update({ phase: 'speaking', answer });
      const spoken = await session.speak(answer, signal);
      measure('speaking', stageStarted, active);
      if (!spoken && current()) update({ issue: 'playback' });
    } catch (error) {
      if (current()) update({ issue: classify(error, state.phase) });
    } finally {
      turn = null;
      rearmAt = now() + REARM_DELAY_MS;
      endedTurn = signal.aborted ? null : active;
      update({ phase: 'idle' });
    }
  }

  function measure(stage: ConversationTiming['stage'], since: number, active: Turn) {
    const time = now();
    if (!active.abort.signal.aborted) {
      reportTiming?.({ stage, elapsedMs: Math.max(0, time - since), firstTurn: active.firstTurn });
    }
    return time;
  }

  function tick() {
    if (!ready()) { cancel(); return; }
    const time = now();
    if (!turn) {
      if (time >= rearmAt && canArm()) {
        if (endedTurn) measure('rearm', rearmAt - REARM_DELAY_MS, endedTurn);
        endedTurn = null;
        arm();
      }
      return;
    }
    if (state.phase !== 'recording' || turn.abort.signal.aborted) return;
    let status: ReturnType<Recorder['status']>;
    try { status = turn.recorder.status(); } catch { turn.decide('failed'); return; }
    if (!status.isRecording) { turn.decide('failed'); return; }
    const metering = status.metering;
    if (status.durationMillis > turn.sampleTime) {
      turn.sampleTime = status.durationMillis;
      if (metering !== undefined && Number.isFinite(metering) && metering >= detection.thresholdDb) {
        if (turn.lastSpeech !== null || (turn.firstLoud !== null && time - turn.firstLoud <= detection.maxOnsetGapMs)) {
          turn.lastSpeech = time;
        } else {
          turn.firstLoud = time;
        }
      } else if (turn.lastSpeech === null) {
        turn.firstLoud = null;
      }
    }
    const elapsed = time - turn.startedAt;
    if (turn.lastSpeech === null) {
      if (elapsed >= detection.startTimeoutMs) turn.decide(Number.isFinite(status.metering) ? 'silence' : 'failed');
    } else if (time - turn.lastSpeech >= detection.endSilenceMs || elapsed >= detection.maxQuestionMs) {
      turn.decide('save');
    }
  }

  return {
    begin, cancel, reset, tick, active: () => turn !== null,
    finish: () => { if (state.phase === 'recording') turn?.decide('save'); },
  };
}
