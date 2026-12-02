export type ConversationPhase = 'idle' | 'recording' | 'finishing' | 'transcribing' | 'asking' | 'speaking';
export type ConversationIssue = 'silence' | 'recording' | 'transcription' | 'frame' | 'question' | 'playback' | 'timeout' | 'authentication' | 'forbidden' | 'memory' | 'askUnavailable' | 'service';
export type AssistantRoute = 'auto' | 'live' | 'history';
export type Answer = {
  answer: string;
  language: string;
  request_id?: string;
  session_id?: string;
  question?: string;
  capability?: string;
  provider?: string;
  uncertainty?: string;
  cloud_used?: boolean;
  processing_ms?: number;
  source_frame_captured_at?: string | null;
};
export type ConversationState = {
  phase: ConversationPhase;
  issue: ConversationIssue | null;
  retryable: boolean;
  question: string;
  answer: Answer | null;
};
export const initialConversation: ConversationState = { phase: 'idle', issue: null, retryable: false, question: '', answer: null };

export function isHistoricalQuestion(question: string): boolean {
  const normalized = question.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[!?.,;:'’-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(now|currently|today|maintenant|actuellement)\b/.test(normalized)) return false;
  return /\b(earlier|previously|before|yesterday|ago|last (?:time|seen|saw|scene)|what did (?:i|we|you|that) (?:see|read|hear|say)|what did (?:was )?(?:written|say|read)|what was (?:written|on|the number|the text)|qu est ce qui etait ecrit|que disait|qu est ce que j ai (?:vu|lu|entendu)|ou ai je vu|quel (?:etait )?(?:le )?(?:numero|texte))\b/.test(normalized);
}

type Recorder = {
  status: () => { isRecording: boolean; durationMillis: number; metering?: number };
  finish: () => Promise<string | null | undefined>;
  cancel: () => Promise<void>;
};
export type ConversationSession = {
  transcribe: (uri: string, signal: AbortSignal) => Promise<{ text: string; status?: string }>;
  ask: (question: string, signal: AbortSignal) => Promise<Answer>;
  speak: (answer: Answer, signal: AbortSignal) => Promise<boolean>;
  command?: (question: string, signal: AbortSignal) => Promise<boolean>;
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
export type SpeechBoundaryState = { firstLoud: number | null; lastSpeech: number | null };
export type SpeechBoundaryOptions = { thresholdDb: number; maxOnsetGapMs: number };
export function observeSpeechBoundary(
  state: SpeechBoundaryState,
  metering: number | undefined,
  now: number,
  options: SpeechBoundaryOptions = speechDefaults,
): SpeechBoundaryState {
  let { firstLoud, lastSpeech } = state;
  if (metering !== undefined && Number.isFinite(metering) && metering >= options.thresholdDb) {
    if (lastSpeech !== null || (firstLoud !== null && now - firstLoud <= options.maxOnsetGapMs)) {
      lastSpeech = now;
    } else {
      firstLoud = now;
    }
  } else if (lastSpeech === null) {
    firstLoud = null;
  }
  return { firstLoud, lastSpeech };
}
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
    recorder: Recorder | null;
    automatic: boolean;
    startedAt: number;
    firstTurn: boolean;
    sampleTime: number;
    firstLoud: number | null;
    lastSpeech: number | null;
    decide: (decision: Decision) => void;
  };
  let turn: Turn | null = null;
  let rearmAt = 0;
  let retryQuestion: string | null = null;

  function update(patch: Partial<ConversationState>) {
    state = { ...state, ...patch };
    publish(state);
  }

  function cancel() {
    if (!turn) return;
    retryQuestion = null;
    turn.abort.abort();
    turn.decide('cancel');
  }

  function reset() {
    cancel();
    endedTurn = null;
    retryQuestion = null;
    update({ issue: null, retryable: false, question: '', answer: null });
  }

  function begin(recorder: Recorder | null, session: ConversationSession, automatic = true, draft = '') {
    if (turn || !ready()) return false;
    let decide!: Turn['decide'];
    const decision = new Promise<Decision>(resolve => { decide = resolve; });
    const active: Turn = {
      abort: new AbortController(), recorder, automatic, startedAt: now(), firstTurn: ++turnCount === 1, sampleTime: -1, firstLoud: null, lastSpeech: null, decide,
    };
    turn = active;
    endedTurn = null;
    retryQuestion = null;
    update({ issue: null, retryable: false, phase: recorder ? 'recording' : 'asking' });
    void run(active, session, decision, draft);
    return true;
  }

  async function run(active: Turn, session: ConversationSession, decision: Promise<Decision>, draft: string) {
    const signal = active.abort.signal;
    const current = () => !signal.aborted && ready();
    try {
      let question = draft.trim();
      if (active.recorder) {
        const outcome = await decision;
        const finishingAt = measure('recording', active.startedAt, active);
        if (current()) update({ phase: 'finishing' });
        if (outcome !== 'save' || !current()) {
          await active.recorder.cancel();
          if (current()) update({ issue: outcome === 'silence' ? 'silence' : 'recording' });
          return;
        }
        const uri = await active.recorder.finish();
        const transcribingAt = measure('finishing', finishingAt, active);
        if (!current()) return;
        if (!uri) { update({ issue: 'recording' }); return; }
        update({ phase: 'transcribing' });
        const transcript = await session.transcribe(uri, signal);
        measure('transcribing', transcribingAt, active);
        if (!current()) return;
        question = transcript.text.trim();
        if (transcript.status === 'no_speech') question = '';
      }
      if (!current()) return;
      if (!question) { update({ issue: 'silence' }); return; }
      if (question.length > 300) { update({ issue: 'question' }); return; }
      if (session.command && await session.command(question, signal)) return;
      if (!current()) return;
      retryQuestion = question;
      update({ phase: 'asking', question, answer: null });
      const askingAt = now();
      const answer = await session.ask(question, signal);
      const speakingAt = measure('asking', askingAt, active);
      if (!current()) return;
      if (!answer.answer.trim()) { update({ issue: 'question' }); return; }
      retryQuestion = null;
      update({ phase: 'speaking', question, answer });
      const spoken = await session.speak(answer, signal);
      measure('speaking', speakingAt, active);
      if (!spoken && current()) update({ issue: 'playback' });
    } catch (error) {
      if (current()) {
        const issue = classify(error, state.phase);
        if (issue === 'authentication' || issue === 'forbidden' || !current()) retryQuestion = null;
        if (current()) update({ issue });
      }
    } finally {
      turn = null;
      rearmAt = now() + REARM_DELAY_MS;
      endedTurn = signal.aborted ? null : active;
      update({ phase: 'idle', retryable: retryQuestion !== null && state.issue !== null });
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
    if (!ready() && turn) { cancel(); return; }
    const time = now();
    if (!turn) {
      if (time >= rearmAt && canArm()) {
        if (endedTurn) measure('rearm', rearmAt - REARM_DELAY_MS, endedTurn);
        endedTurn = null;
        arm();
      }
      return;
    }
    if (state.phase !== 'recording' || turn.abort.signal.aborted || !turn.recorder) return;
    let status: ReturnType<Recorder['status']>;
    try { status = turn.recorder.status(); } catch { turn.decide('failed'); return; }
    if (!status.isRecording) { turn.decide('failed'); return; }
    const metering = status.metering;
    if (status.durationMillis > turn.sampleTime) {
      turn.sampleTime = status.durationMillis;
      const boundary = observeSpeechBoundary(
        { firstLoud: turn.firstLoud, lastSpeech: turn.lastSpeech },
        metering,
        time,
        detection,
      );
      turn.firstLoud = boundary.firstLoud;
      turn.lastSpeech = boundary.lastSpeech;
    }
    const elapsed = time - turn.startedAt;
    if (!turn.automatic) {
      if (elapsed >= 120000) turn.decide('save');
      return;
    }
    if (turn.lastSpeech === null) {
      if (elapsed >= detection.startTimeoutMs) turn.decide(Number.isFinite(status.metering) ? 'silence' : 'failed');
    } else if (time - turn.lastSpeech >= detection.endSilenceMs || elapsed >= detection.maxQuestionMs) {
      turn.decide('save');
    }
  }

  return {
    begin, cancel, reset, tick, active: () => turn !== null,
    submit: (question: string, session: ConversationSession) => !!question.trim() && begin(null, session, false, question),
    retry: (session: ConversationSession) => retryQuestion !== null && begin(null, session, false, retryQuestion),
    latestAnswer: () => state.answer,
    finish: () => { if (state.phase === 'recording') turn?.decide('save'); },
  };
}
