import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { useLocalAudio } from './useLocalAudio';
import { isPendingRequest, type DashboardRequest } from '../services/dashboardLinks';
import { confirmDashboardVoice, discardDashboardRecording, interpretDashboardVoice, type VoiceAction } from '../services/dashboardVoice';
import { getSpeechIssue, isSpeechActive, reserveSpeech, speakToCompletion, subscribeSpeech } from '../services/speechService';
import { ApiError, RequestTimeoutError } from '../services/walklinApi';
import { observeSpeechBoundary } from '../services/conversation';

type Audio = ReturnType<typeof useLocalAudio>;
type Challenge = Extract<Awaited<ReturnType<typeof interpretDashboardVoice>>, { status: 'awaiting_confirmation' }>['challenge'];
type Phase = 'prompting' | 'ready' | 'starting' | 'recording' | 'processing' | 'complete';
type Run = {
  request: DashboardRequest;
  token: string;
  language: 'en' | 'fr';
  controller: AbortController;
  capture: NonNullable<ReturnType<Audio['reserveRecording']>>;
  releaseSpeech: () => void;
  challenge?: Challenge;
  phase: Phase;
  automatic: boolean;
  instruction?: string;
  deadline?: ReturnType<typeof setTimeout>;
  recordingTime?: ReturnType<typeof setTimeout>;
  silenceMonitor?: ReturnType<typeof setInterval>;
};

function errorMessage(status: number, french: boolean) {
  switch (status) {
    case 401:
    case 403:
      return french ? 'Autorisation du téléphone expirée. Reconnectez le téléphone.' : 'Phone authorization expired. Reconnect the phone.';
    case 404:
    case 409:
      return french ? 'La demande ou la confirmation n’est plus disponible.' : 'The request or confirmation is no longer available.';
    case 413:
      return french ? 'Enregistrement vide ou trop volumineux. Réessayez.' : 'The recording was empty or too large. Record a shorter command.';
    case 415:
    case 422:
      return french ? 'Enregistrement incompatible. Utilisez Accepter ou Refuser.' : 'Recording format or request unavailable. Use Accept or Reject.';
    case 429:
      return french ? 'Attendez avant de réessayer ou utilisez les boutons.' : 'Wait before retrying, or use the buttons.';
    case 504:
      return french ? 'La reconnaissance vocale a expiré. Utilisez les boutons ou réessayez.' : 'Speech recognition timed out. Use the buttons or retry.';
    default:
      return french ? 'Décision vocale indisponible. Utilisez Accepter ou Refuser.' : 'Voice decision unavailable. Use Accept or Reject.';
  }
}

function speechIssueMessage(issue: ReturnType<typeof getSpeechIssue>, french: boolean) {
  switch (issue) {
    case 'voice_unavailable': return french ? 'La voix sélectionnée est indisponible. Choisissez une autre voix.' : 'The selected voice is unavailable. Choose another voice.';
    case 'busy':
    case 'audio_busy': return french ? 'La lecture audio est occupée. Réessayez ou utilisez les boutons.' : 'Speech is temporarily busy. Try again or use the buttons.';
    case 'cancelled': return french ? 'La lecture vocale a été interrompue. Utilisez les boutons.' : 'Speech was interrupted. Use the buttons.';
    case 'timeout': return french ? 'La confirmation vocale a expiré. Utilisez les boutons.' : 'Voice confirmation timed out. Use the buttons.';
    default: return french ? 'Le service de confirmation vocale est indisponible. Utilisez les boutons.' : 'Voice confirmation service is unavailable. Use the buttons.';
  }
}

export function useDashboardVoice(token: string | undefined, requests: DashboardRequest[], french: boolean, voiceEnabled: boolean,
  handsFreeOrAudio: boolean | Audio,
  audioOrDecision: Audio | ((id: string, action: VoiceAction) => void),
  decisionOrAuthLost: ((id: string, action: VoiceAction) => void) | (() => void),
  maybeAuthLost?: () => void) {
  // Keep the previous signature working for existing consumers:
  // (token, requests, french, voiceEnabled, audio, onDecision, onAuthLost).
  const handsFreeEnabled = typeof handsFreeOrAudio === 'boolean' ? handsFreeOrAudio : false;
  const audio = (typeof handsFreeOrAudio === 'boolean' ? audioOrDecision : handsFreeOrAudio) as Audio;
  const onDecision = (typeof handsFreeOrAudio === 'boolean' ? decisionOrAuthLost : audioOrDecision) as (id: string, action: VoiceAction) => void;
  const onAuthLost = (typeof handsFreeOrAudio === 'boolean' ? maybeAuthLost : decisionOrAuthLost) as () => void;
  const current = useRef<Run | null>(null);
  const latest = useRef({ token, requests, voiceEnabled, handsFreeEnabled, audio, onDecision, onAuthLost });
  const [view, setView] = useState<{ id: string; phase: Phase; prompt: string; automatic: boolean } | null>(null);
  const [feedback, setFeedback] = useState('');
  const [feedbackRequestId, setFeedbackRequestId] = useState<string | null>(null);
  const feedbackIdRef = useRef<string | null>(null);
  function showFeedback(requestId: string, message: string) {
    if (current.current && current.current.request.request_id !== requestId) return;
    feedbackIdRef.current = requestId;
    setFeedbackRequestId(requestId);
    setFeedback(message);
  }
  function clearFeedback(requestId?: string) {
    if (requestId && feedbackIdRef.current !== requestId) return;
    feedbackIdRef.current = null;
    setFeedbackRequestId(null);
    setFeedback('');
  }
  const beginRef = useRef<(request: DashboardRequest, automatic?: boolean) => void>(() => {});
  useLayoutEffect(() => { latest.current = { token, requests, voiceEnabled, handsFreeEnabled, audio, onDecision, onAuthLost }; },
    [token, requests, voiceEnabled, handsFreeEnabled, audio, onDecision, onAuthLost]);

  function valid(run: Run) {
    return current.current === run && !run.controller.signal.aborted && AppState.currentState === 'active' &&
      latest.current.token === run.token && isPendingRequest(run.request) &&
      (!run.automatic || (latest.current.voiceEnabled && latest.current.handsFreeEnabled && latest.current.audio.micPermission === true)) &&
      (!run.challenge || Date.now() < run.challenge.expiresAt);
  }

  function release(run: Run, update = true) {
    if (current.current !== run) return;
    current.current = null;
    clearTimeout(run.deadline);
    clearTimeout(run.recordingTime);
    clearInterval(run.silenceMonitor);
    run.controller.abort();
    if (update) setView(null);
    const capture = latest.current.audio;
    void capture.cancelRecording().finally(() => {
      run.capture.release();
      run.releaseSpeech();
    });
  }
  const releaseRef = useRef(release);
  useLayoutEffect(() => { releaseRef.current = release; });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' && current.current) releaseRef.current(current.current);
    });
    return () => { subscription.remove(); if (current.current) releaseRef.current(current.current, false); };
  }, []);
  useEffect(() => {
    if (typeof subscribeSpeech !== 'function') return undefined;
    return subscribeSpeech(status => {
      if ((status === 'speaking' || status === 'idle') && !current.current && feedbackIdRef.current) clearFeedback(feedbackIdRef.current);
    });
  }, []);
  useEffect(() => {
    const run = current.current;
    if (run && (run.token !== token || (run.phase !== 'complete' &&
        !requests.some(request => request.request_id === run.request.request_id)))) {
      clearFeedback(run.request.request_id);
      releaseRef.current(run);
    }
    if (feedbackIdRef.current && !requests.some(request => request.request_id === feedbackIdRef.current)) clearFeedback(feedbackIdRef.current);
  }, [requests, token]);

  useEffect(() => {
    if (!voiceEnabled || !handsFreeEnabled || !token || AppState.currentState !== 'active' || current.current) return;
    const pending = requests.find(request => isPendingRequest(request));
    if (pending) beginRef.current(pending, true);
  }, [requests, token, voiceEnabled, handsFreeEnabled]);

  function setPhase(run: Run, phase: Phase) {
    run.phase = phase;
    setView({ id: run.request.request_id, phase, prompt: run.instruction ?? '', automatic: run.automatic });
  }

  function scheduleExpiry(run: Run) {
    clearTimeout(run.deadline);
    const deadline = Math.min(Date.parse(run.request.expires_at), run.challenge?.expiresAt ?? Infinity);
    run.deadline = setTimeout(() => {
      if (current.current !== run) return;
      showFeedback(run.request.request_id, run.language === 'fr' ? 'Le délai a expiré.' : 'The voice decision window expired.');
      release(run);
    }, Math.max(0, deadline - Date.now()));
  }

  async function prompt(run: Run, message: string) {
    run.instruction = message;
    setPhase(run, 'prompting');
    let prompted = true;
    if (latest.current.voiceEnabled) {
      prompted = await speakToCompletion(message, run.language === 'fr' ? 'french' : 'english', run.controller.signal, run.capture.owner);
    }
    if (!valid(run)) return;
    if (!prompted) {
      const issue = typeof getSpeechIssue === 'function' ? getSpeechIssue() : null;
      showFeedback(run.request.request_id, speechIssueMessage(issue, run.language === 'fr'));
      if (run.automatic) {
        release(run);
        return;
      }
    }
    if (valid(run)) {
      setPhase(run, 'ready');
      if (run.automatic) void record(run.request.request_id);
    }
  }

  function begin(request: DashboardRequest, automatic = false) {
    if (!token || current.current || AppState.currentState !== 'active' || !isPendingRequest(request) ||
        !requests.some(item => item.request_id === request.request_id) ||
        (automatic && (!voiceEnabled || !handsFreeEnabled || audio.micPermission !== true))) return;
    clearFeedback();
    const capture = audio.reserveRecording(discardDashboardRecording);
    const releaseSpeech = capture && reserveSpeech(capture.owner);
    if (!capture || !releaseSpeech) {
      capture?.release();
      showFeedback(request.request_id, french ? 'Attendez que l’audio se termine, puis réessayez.' : 'Wait for the current audio to finish, then retry.');
      return;
    }
    const run: Run = { request, token, language: french ? 'fr' : 'en', controller: new AbortController(),
      capture, releaseSpeech, phase: 'prompting', automatic };
    current.current = run;
    scheduleExpiry(run);
    void prompt(run, french
      ? `${request.dashboard_name}. Enregistrez « J’autorise cette demande » ou « Je refuse cette demande ».`
      : `${request.dashboard_name}. Record “Approve this dashboard request” or “Reject this dashboard request”.`);
  }

  beginRef.current = begin;

  function monitorAutomaticRecording(run: Run) {
    clearInterval(run.silenceMonitor);
    const startedAt = Date.now();
    let boundary = { firstLoud: null as number | null, lastSpeech: null as number | null };
    run.silenceMonitor = setInterval(() => {
      if (!valid(run) || run.phase !== 'recording') {
        clearInterval(run.silenceMonitor);
        return;
      }
      const status = latest.current.audio.recorderState;
      const now = Date.now();
      if (!status.isRecording) {
        clearInterval(run.silenceMonitor);
        showFeedback(run.request.request_id, run.language === 'fr' ? 'Le microphone s’est arrêté. Réessayez.' : 'The microphone stopped before a command was heard. Try again.');
        release(run);
        return;
      }
      boundary = observeSpeechBoundary(boundary, status.metering, now, { thresholdDb: -42, maxOnsetGapMs: 500 });
      if (boundary.lastSpeech === null && now - startedAt >= 5000) {
        clearInterval(run.silenceMonitor);
        showFeedback(run.request.request_id, run.language === 'fr' ? 'Aucune parole détectée. Réessayez.' : 'No speech detected. Try again.');
        release(run);
      } else if (boundary.lastSpeech !== null && now - boundary.lastSpeech >= 1150) {
        clearInterval(run.silenceMonitor);
        void submit(run.request.request_id);
      } else if (now - startedAt >= 8000) {
        clearInterval(run.silenceMonitor);
        if (boundary.lastSpeech === null) {
          showFeedback(run.request.request_id, run.language === 'fr' ? 'Aucune parole détectée. Réessayez.' : 'No speech detected. Try again.');
          release(run);
        } else {
          void submit(run.request.request_id);
        }
      }
    }, 100);
  }

  async function record(id: string) {
    const run = current.current;
    if (!run || run.request.request_id !== id || run.phase !== 'ready' || !valid(run) || isSpeechActive()) return;
    clearFeedback();
    setPhase(run, 'starting');
    const capture = latest.current.audio;
    const started = await capture.startRecording(undefined, () => valid(run), run.capture.owner);
    if (!valid(run)) return;
    if (!started) {
      showFeedback(run.request.request_id, run.language === 'fr' ? 'Microphone indisponible. Vérifiez son autorisation ou utilisez les boutons.' :
        'Microphone unavailable. Check its permission or use the buttons.');
      release(run);
      return;
    }
    setPhase(run, 'recording');
    if (run.automatic) monitorAutomaticRecording(run);
    else run.recordingTime = setTimeout(() => { void submit(id); }, 8000);
  }

  async function submit(id: string) {
    const run = current.current;
    if (!run || run.request.request_id !== id || run.phase !== 'recording' || !valid(run)) return;
    clearTimeout(run.recordingTime);
    clearInterval(run.silenceMonitor);
    setPhase(run, 'processing');
    const fr = run.language === 'fr';
    let uri: string | null | undefined;
    try {
      uri = await latest.current.audio.stopRecording(run.capture.owner);
      if (!valid(run)) return;
      if (!uri) throw new Error('Recording unavailable.');
      const signal = run.controller.signal;
      const result = run.challenge
        ? await confirmDashboardVoice(id, run.token, uri, run.language, signal, run.challenge)
        : await interpretDashboardVoice(id, run.token, uri, run.language, signal);
      if (!valid(run)) return;
      if (result.status === 'awaiting_confirmation') {
        run.challenge = result.challenge;
        scheduleExpiry(run);
        if (!valid(run)) return;
        const phrase = result.challenge.action === 'approve'
          ? (fr ? 'Je confirme l’autorisation' : 'Confirm dashboard approval')
          : (fr ? 'Je confirme le refus' : 'Confirm dashboard rejection');
        await prompt(run, fr ? `${run.request.dashboard_name}. Dans un nouvel enregistrement, dites « ${phrase} ».`
          : `${run.request.dashboard_name}. In a new recording, say “${phrase}”.`);
        return;
      }
      if (result.status === 'uncertain') {
        showFeedback(run.request.request_id, result.reason === 'mismatched_confirmation'
          ? (fr ? 'La confirmation ne correspond pas.' : 'The confirmation did not match.')
          : (fr ? 'Commande incertaine. Réessayez ou utilisez les boutons.' : 'The command was unclear. Try again or use the buttons.'));
        release(run);
        return;
      }
      clearTimeout(run.deadline);
      setPhase(run, 'complete');
      latest.current.onDecision(id, result.action);
      const message = result.action === 'approve'
        ? (fr ? `${run.request.dashboard_name} a été autorisé.` : `${run.request.dashboard_name} was approved.`)
        : (fr ? `La demande de ${run.request.dashboard_name} a été refusée.` : `${run.request.dashboard_name} was rejected.`);
      showFeedback(run.request.request_id, message);
      if (latest.current.voiceEnabled) {
        const played = await speakToCompletion(message, fr ? 'french' : 'english', signal, run.capture.owner);
        if (!played && current.current === run) {
          const issue = typeof getSpeechIssue === 'function' ? getSpeechIssue() : null;
          showFeedback(run.request.request_id, speechIssueMessage(issue, fr));
        }
      }
      release(run);
    } catch (error) {
      if (!valid(run)) return;
      const status = error instanceof ApiError ? error.status : error instanceof RequestTimeoutError ? 504 : 0;
      showFeedback(run.request.request_id, errorMessage(status, fr));
      release(run);
      if (status === 401 || status === 403) latest.current.onAuthLost();
    } finally {
      if (uri) discardDashboardRecording(uri);
    }
  }

  function cancel(id?: string) {
    const run = current.current;
    if (run && (!id || run.request.request_id === id)) {
      clearFeedback(run.request.request_id);
      release(run);
    } else if (id) clearFeedback(id);
  }

  return { view, feedback, feedbackRequestId, begin, record, submit, cancel };
}
