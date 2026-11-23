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
};

const SPEECH_DB = -42;
const START_TIMEOUT_MS = 5500;
const END_SILENCE_MS = 1150;
const MAX_QUESTION_MS = 25000;
const REARM_DELAY_MS = 450;
type Decision = 'save' | 'silence' | 'cancel' | 'failed';

export function createConversation({ ready, canArm, arm, publish, classify, now = Date.now }: Options) {
  let state = initialConversation;
  type Turn = {
    abort: AbortController;
    recorder: Recorder;
    startedAt: number;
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
    update({ issue: null, question: '', answer: null });
  }

  function begin(recorder: Recorder, session: Session) {
    if (turn || !ready()) return false;
    let decide!: Turn['decide'];
    const decision = new Promise<Decision>(resolve => { decide = resolve; });
    const active: Turn = {
      abort: new AbortController(), recorder, startedAt: now(), sampleTime: -1, firstLoud: null, lastSpeech: null, decide,
    };
    turn = active;
    update({ ...initialConversation, phase: 'recording' });
    void run(active, session, decision);
    return true;
  }

  async function run(active: Turn, session: Session, decision: Promise<Decision>) {
    const signal = active.abort.signal;
    const current = () => !signal.aborted && ready();
    try {
      const outcome = await decision;
      update({ phase: 'finishing' });
      if (outcome !== 'save' || !current()) {
        await active.recorder.cancel();
        if (current()) update({ issue: outcome === 'silence' ? 'silence' : 'recording' });
        return;
      }
      const uri = await active.recorder.finish();
      if (!current()) return;
      if (!uri) { update({ issue: 'recording' }); return; }
      update({ phase: 'transcribing' });
      const transcript = await session.transcribe(uri, signal);
      if (!current()) return;
      const question = transcript.text.trim();
      if (!question || transcript.status === 'no_speech') { update({ issue: 'silence' }); return; }
      if (question.length > 300) { update({ issue: 'question' }); return; }
      update({ phase: 'asking', question });
      const answer = await session.ask(question, signal);
      if (!current()) return;
      if (!answer.answer.trim()) { update({ issue: 'question' }); return; }
      update({ phase: 'speaking', answer });
      if (!await session.speak(answer, signal) && current()) update({ issue: 'playback' });
    } catch (error) {
      if (current()) update({ issue: classify(error, state.phase) });
    } finally {
      turn = null;
      rearmAt = now() + REARM_DELAY_MS;
      update({ phase: 'idle' });
    }
  }

  function tick() {
    if (!ready()) { cancel(); return; }
    const time = now();
    if (!turn) {
      if (time >= rearmAt && canArm()) arm();
      return;
    }
    if (state.phase !== 'recording' || turn.abort.signal.aborted) return;
    let status: ReturnType<Recorder['status']>;
    try { status = turn.recorder.status(); } catch { turn.decide('failed'); return; }
    if (!status.isRecording) { turn.decide('failed'); return; }
    const metering = status.metering;
    if (status.durationMillis > turn.sampleTime) {
      turn.sampleTime = status.durationMillis;
      if (metering !== undefined && Number.isFinite(metering) && metering >= SPEECH_DB) {
        if (turn.lastSpeech !== null || (turn.firstLoud !== null && time - turn.firstLoud <= 500)) {
          turn.lastSpeech = time;
        } else {
          turn.firstLoud = time;
        }
      }
    }
    const elapsed = time - turn.startedAt;
    if (turn.lastSpeech === null) {
      if (elapsed >= START_TIMEOUT_MS) turn.decide(Number.isFinite(status.metering) ? 'silence' : 'failed');
    } else if (time - turn.lastSpeech >= END_SILENCE_MS || elapsed >= MAX_QUESTION_MS) {
      turn.decide('save');
    }
  }

  return {
    begin, cancel, reset, tick, active: () => turn !== null,
    finish: () => { if (state.phase === 'recording') turn?.decide('save'); },
  };
}
