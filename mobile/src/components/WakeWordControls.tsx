import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Text } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { isSpeechActive, speakToCompletion } from '../services/speechService';
import { ApiError, RequestTimeoutError, askGroundedQuestion, transcribeAudio } from '../services/walklinApi';
import { createConversation, initialConversation } from '../services/conversation';
import { registerWakeAudioGuard } from '../services/wakeAudioGuard';
import { createWakeController, initialWakeState, type WakeEngine } from '../services/wakeWord';
import copy from '../constants/copy';
import { Button, Card, Notice, styles } from './ui';

const engine = Platform.OS === 'android'
  ? requireOptionalNativeModule<WakeEngine>('WalklinWakeWord')
  : null;
const timingEnabled = __DEV__ && typeof process !== 'undefined' &&
  process.env.EXPO_PUBLIC_WALKLIN_TIMING === '1';
const now = () => typeof performance === 'undefined' ? Date.now() : performance.now();
function reportTiming(stage: string, elapsedMs: number) {
  if (timingEnabled && Number.isFinite(elapsedMs)) console.info('[Walklin timing]', { stage, elapsedMs });
}

const text = {
  English: {
    ask: 'Ask a question', finish: 'Finish recording', panel: 'Wake-word testing',
    recordingQuestion: 'Listening to your question...', finishing: 'Finishing recording...',
    next: 'Recording saved on this phone. Open the recording tools, tap Transcribe recording, then review the text and submit your question.',
    openTools: 'Open recording tools', pauseAuto: 'Pause hands-free', resumeAuto: 'Resume hands-free',
    transcribing: 'Transcribing your question...', asking: 'Checking the camera...', speaking: 'Reading the answer...',
    silence: 'No speech detected. Say Hey Walklin to try again.',
    recordingError: 'Could not finish recording. Try the manual recorder.',
    retryRecordingCleanup: 'Retry microphone release',
    transcriptionError: 'Transcription failed. Try again or open recording tools.',
    frame: 'Keep the camera active and pointed at the subject, then ask again.',
    questionError: 'Could not answer this question. Try a short question about visible objects or text.',
    playback: 'The answer is displayed. Voice playback did not finish.',
    timeout: 'The request timed out. Try again.',
    authentication: 'Pair this phone again to ask questions.',
    service: 'The local AI service is unavailable. Try again when it is running.',
    available: 'Wake engine available', unavailable: 'Wake engine unavailable. Use Ask a question.',
    allowed: 'Microphone permission granted', denied: 'Microphone permission denied',
    checking: 'Checking microphone permission', permission: 'Allow microphone',
    start: 'Start wake listener', stop: 'Stop wake listener',
    paused: 'Hands-free paused', idle: 'Wake listener stopped', starting: 'Starting wake listener', listening: 'Listening for Hey Walklin',
    releasing: 'Releasing wake microphone', acquiring: 'Starting question recorder',
    detections: 'Wake detections', released: 'Wake microphone released', owned: 'Wake microphone release pending',
    failed: 'Question recorder could not start.',
    busy: 'Finish recording or playback before starting the wake listener.',
    runtime: 'Wake listener failed. Try starting it again.', retryRelease: 'Microphone release could not be confirmed. Tap Stop before retrying.',
  },
  French: {
    ask: 'Poser une question', finish: 'Terminer l’enregistrement', panel: 'Test du mot d’activation',
    recordingQuestion: 'À l’écoute de votre question...', finishing: 'Finalisation de l’enregistrement…',
    next: 'Enregistrement sauvegardé sur ce téléphone. Ouvrez les outils, transcrivez l’enregistrement, puis relisez le texte et envoyez votre question.',
    openTools: 'Ouvrir les outils d’enregistrement', pauseAuto: 'Suspendre le mode mains libres', resumeAuto: 'Reprendre le mode mains libres',
    transcribing: 'Transcription de votre question...', asking: 'Analyse de la caméra...', speaking: 'Lecture de la réponse...',
    silence: 'Aucune parole détectée. Dites Hey Walklin pour réessayer.',
    recordingError: 'Impossible de terminer l’enregistrement. Essayez le mode manuel.',
    retryRecordingCleanup: 'Retenter la libération du microphone',
    transcriptionError: 'La transcription a échoué. Réessayez ou ouvrez les outils.',
    frame: 'Gardez la caméra active et orientée vers le sujet, puis réessayez.',
    questionError: 'Posez une question courte sur un objet visible ou un texte.',
    playback: 'La réponse est affichée. La lecture audio a été interrompue.',
    timeout: 'Le délai a expiré. Réessayez.',
    authentication: 'Associez de nouveau ce téléphone pour poser des questions.',
    service: 'Le service local est indisponible. Réessayez lorsqu’il sera actif.',
    available: 'Détecteur disponible', unavailable: 'Détecteur indisponible. Utilisez Poser une question.',
    allowed: 'Autorisation du microphone accordée', denied: 'Autorisation du microphone refusée',
    checking: 'Vérification de l’autorisation du microphone', permission: 'Autoriser le microphone',
    start: 'Démarrer la détection', stop: 'Arrêter la détection',
    paused: 'Mode mains libres en pause', idle: 'Détection arrêtée', starting: 'Démarrage de la détection', listening: 'À l’écoute de Hey Walklin',
    releasing: 'Libération du microphone', acquiring: 'Démarrage de l’enregistrement',
    detections: 'Détections', released: 'Microphone du détecteur libéré', owned: 'Libération du microphone en attente',
    failed: 'Impossible de démarrer l’enregistrement.',
    busy: 'Terminez l’enregistrement ou la lecture avant de lancer la détection.',
    runtime: 'Échec de la détection. Essayez de la redémarrer.', retryRelease: 'Libération non confirmée. Appuyez sur Arrêter avant de réessayer.',
  },
} as const;

export default function WakeWordControls({ openRecorder, revealRecording }: { openRecorder: () => void; revealRecording: () => void }) {
  const { assistant, preferences } = useWalklin();
  const t = text[preferences.language];
  const shared = copy[preferences.language];
  const [snapshot, setStatus] = useState(initialWakeState);
  const controller = useRef<ReturnType<typeof createWakeController> | null>(null);
  const conversation = useRef<ReturnType<typeof createConversation> | null>(null);
  const [turn, setTurn] = useState(initialConversation);
  const [auto, setAuto] = useState(true);
  const autoEnabled = useRef(true);
  const voiceEnabled = useRef(preferences.voiceFeedbackEnabled);
  const latest = useRef(assistant);
  const focused = useRef(false);
  useLayoutEffect(() => {
    latest.current = assistant;
    voiceEnabled.current = preferences.voiceFeedbackEnabled;
  }, [assistant, preferences.voiceFeedbackEnabled]);

  useLayoutEffect(() => {
    let windowFocused = true;
    let wasReady = false;
    const ready = () => {
      const a = latest.current;
      return focused.current && windowFocused && AppState.currentState === 'active' && a.state === 'active' &&
        !!a.activeSession && !!a.pairedDevice &&
        a.ownsActiveCamera(a.activeSession.session_id, a.pairedDevice.access_token);
    };
    const instance = createWakeController({
      engine,
      canRecord: () => ready() && !session.active() && !latest.current.audio.recordingBusyRef.current &&
        !latest.current.audio.audioRecorder.isRecording,
      eligibility: () => {
        const { audio } = latest.current;
        if (!ready() || audio.hasActiveAudio() || isSpeechActive()) return 'busy';
        return audio.micPermission === true ? 'ready' : 'permission';
      },
      record: async (release, current, triggeredByWake) => {
        const { audio, activeSession, pairedDevice } = latest.current;
        const automatic = triggeredByWake && autoEnabled.current;
        const handoffStarted = now();
        let releasedAt = handoffStarted;
        const started = await audio.startRecording(async () => {
          const released = await release();
          reportTiming('microphone handoff', now() - handoffStarted);
          releasedAt = now();
          return released;
        }, () => current() && ready());
        if (started) reportTiming('recording initialization', now() - releasedAt);
        if (started && automatic && activeSession && pairedDevice) {
          const id = activeSession.session_id;
          const token = pairedDevice.access_token;
          if (!current() || !latest.current.ownsActiveCamera(id, token)) {
            await audio.cancelRecording();
            return false;
          }
          const began = session.begin({
            status: () => {
              const sample = latest.current.audio.recorderState;
              return {
                isRecording: audio.audioRecorder.isRecording,
                durationMillis: sample.isRecording ? sample.durationMillis : -1,
                metering: sample.isRecording ? sample.metering : undefined,
              };
            },
            finish: audio.stopRecording,
            cancel: audio.cancelRecording,
          }, {
            transcribe: async (uri, signal) => {
              const result = await transcribeAudio(id, token, uri, signal);
              if (!signal.aborted) reportTiming('worker transcription', result.processing_ms);
              return result;
            },
            ask: async (question, signal) => {
              const result = await askGroundedQuestion(id, token, question, signal);
              if (!signal.aborted) reportTiming('backend camera analysis', result.processing_ms);
              return result;
            },
            speak: (answer, signal) => {
              if (!voiceEnabled.current) return Promise.resolve(true);
              if (latest.current.audio.hasActiveAudio() || isSpeechActive()) return Promise.resolve(false);
              return speakToCompletion(answer.answer, answer.language.toLowerCase().startsWith('fr') ? 'french' : 'english', signal);
            },
          });
          if (!began) { await audio.cancelRecording(); return false; }
        }
        return started;
      },
      publish: value => { if (controller.current === instance) setStatus(value); },
    });
    const session = createConversation({
      ready: () => ready() && latest.current.audio.micPermission === true,
      now,
      reportTiming: timingEnabled
        ? metric => console.info('[Walklin conversation timing]', metric)
        : undefined,
      canArm: () => {
        const state = instance.snapshot();
        return autoEnabled.current && !!engine?.isAvailable() && state.phase === 'idle' && state.released &&
          state.error !== 'runtime' && state.error !== 'permission' &&
          !latest.current.audio.hasActiveAudio() && !isSpeechActive();
      },
      arm: () => { void instance.start(); },
      publish: value => { if (conversation.current === session) setTurn(value); },
      classify: (error, phase) => {
        if (error instanceof RequestTimeoutError || (error instanceof ApiError && error.status === 504)) return 'timeout';
        if (error instanceof ApiError) {
          if (error.status === 401) return 'authentication';
          if (error.code === 'stale_frame' || error.code === 'no_frame') return 'frame';
          if (error.status >= 500 || error.status === 429) return 'service';
        }
        if (phase === 'transcribing') return 'transcription';
        if (phase === 'finishing') return 'recording';
        return phase === 'speaking' ? 'playback' : 'question';
      },
    });
    controller.current = instance;
    conversation.current = session;
    const tick = () => {
      const eligible = ready() && latest.current.audio.micPermission === true;
      if (!eligible && wasReady) void instance.stop();
      wasReady = eligible;
      session.tick();
    };
    const timer = setInterval(tick, 200);
    const event = engine?.addListener('onWakeState', instance.onEvent);
    const appState = AppState.addEventListener('change', next => {
      if (next !== 'active') { session.cancel(); void instance.stop(); }
    });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => {
      windowFocused = false;
      session.cancel();
      void instance.stop();
    }) : null;
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', () => {
      windowFocused = true;
    }) : null;
    const stop = async () => {
      const released = await instance.stop();
      if (released && controller.current !== instance) unregister();
      return released;
    };
    const unregister = registerWakeAudioGuard(stop);
    return () => {
      clearInterval(timer);
      controller.current = null;
      conversation.current = null;
      session.cancel();
      event?.remove();
      appState.remove();
      blur?.remove();
      focus?.remove();
      void stop();
    };
  }, []);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; conversation.current?.cancel(); void controller.current?.stop(); };
  }, []));

  const sessionId = assistant.activeSession?.session_id;
  const sessionToken = assistant.pairedDevice?.access_token;
  useLayoutEffect(() => {
    const current = controller.current;
    const activeConversation = conversation.current;
    return () => { activeConversation?.reset(); void current?.stop(); };
  }, [sessionId, sessionToken]);
  useLayoutEffect(() => {
    if (assistant.state !== 'active' || assistant.audio.micPermission === false) void controller.current?.stop();
  }, [assistant.state, assistant.audio.micPermission]);

  const audio = assistant.audio;
  const recording = audio.recorderState.isRecording || audio.voiceState === 'listening';
  const ready = assistant.state === 'active' && !!sessionId;
  const handingOff = snapshot.phase === 'acquiring';
  const processing = audio.voiceState === 'processing';
  const seconds = audio.recorderState.isRecording ? Math.floor(audio.recorderState.durationMillis / 1000) : 0;
  const elapsed = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const conversational = turn.phase !== 'idle';
  const saved = !conversational && audio.voiceState === 'completed' && !!audio.recordingUri;
  const turnNotice = turn.issue && ({
    silence: t.silence, recording: t.recordingError, transcription: t.transcriptionError,
    frame: t.frame, question: t.questionError, playback: t.playback, timeout: t.timeout,
    authentication: t.authentication, service: t.service,
  })[turn.issue];
  const shownWake = useRef(0);
  useLayoutEffect(() => {
    if (recording && snapshot.acquired && snapshot.count > shownWake.current) {
      shownWake.current = snapshot.count;
      revealRecording();
    }
  }, [recording, revealRecording, snapshot.acquired, snapshot.count]);
  const error = snapshot.error && ({
    unavailable: t.unavailable, permission: t.denied, busy: t.busy, runtime: t.runtime,
    release: t.retryRelease, recorder: audio.micPermission === false ? t.denied : t.failed,
  })[snapshot.error];

  const notice = audio.audioError ? shared[audio.audioError] : error;
  const questionControls = <>
    {processing ? <Text accessibilityLiveRegion="polite" style={styles.sectionTitle}>{t.finishing}</Text>
      : recording ? <>
        <Text accessibilityLiveRegion="polite" style={styles.sectionTitle}>{t.recordingQuestion}</Text>
        <Text accessibilityLabel={`${shared.duration}: ${elapsed}`} style={styles.label}>{elapsed} / {turn.phase === 'recording' ? '00:25' : '02:00'}</Text>
        <Button label={t.finish} disabled={audio.recordingBusy} onPress={() => {
          if (conversation.current?.active()) conversation.current.finish();
          else void audio.stopRecording();
        }} />
      </> : handingOff ? <Text accessibilityLiveRegion="polite" style={styles.sectionTitle}>{t.acquiring}</Text>
      : <Button label={t.ask} variant={__DEV__ ? 'secondary' : 'primary'}
        disabled={conversational || audio.recordingBusy || !ready} onPress={() => { void controller.current?.activate(); }} />}
    {(!processing && (recording || handingOff)) && <Button label={shared.cancelRecording} variant="secondary" onPress={() => {
      void controller.current?.stop();
      if (conversation.current?.active()) conversation.current.cancel();
      else void audio.cancelRecording();
    }} />}
    {notice && <Notice text={notice} error />}
    {!processing && !conversational && audio.needsRecordingCleanup?.() &&
      <Button label={t.retryRecordingCleanup} variant="secondary" disabled={audio.recordingBusy}
        onPress={() => { void audio.cancelRecording(); }} />}
    {turn.phase === 'transcribing' && <Notice text={t.transcribing} />}
    {turn.phase === 'asking' && <Notice text={t.asking} />}
    {turn.phase === 'speaking' && <Notice text={t.speaking} />}
    {turn.question !== '' && <Text selectable style={styles.body}>{turn.question}</Text>}
    {turn.answer && <Text selectable accessibilityLiveRegion="polite" style={styles.sectionTitle}>{turn.answer.answer}</Text>}
    {turnNotice && <Notice text={turnNotice} error={turn.issue !== 'silence'} />}
    {saved && <>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{t.next}</Text>
      <Button label={t.openTools} variant="secondary" onPress={openRecorder} />
    </>}
  </>;

  return <Card>
    {questionControls}
    {ready && engine?.isAvailable() && !conversational && !recording && !processing && !handingOff &&
      <Text accessibilityLiveRegion="polite" style={styles.body}>{auto ? t[snapshot.phase] : t.paused}</Text>}
    {ready && engine?.isAvailable() && audio.micPermission !== true && <Button label={t.permission} variant="secondary"
      disabled={audio.recordingBusy} onPress={() => { void audio.requestMicPermission(); }} />}
    {ready && engine?.isAvailable() && <Button label={auto ? t.pauseAuto : t.resumeAuto} variant="secondary" onPress={() => {
      autoEnabled.current = !autoEnabled.current;
      setAuto(autoEnabled.current);
      if (!autoEnabled.current) {
        conversation.current?.cancel();
        void controller.current?.stop();
      } else if (!conversation.current?.active()) {
        void controller.current?.start();
      }
    }} />}
    {!__DEV__ && !snapshot.released && snapshot.error === 'release' &&
      <Button label={t.stop} variant="secondary" onPress={() => { void controller.current?.stop(); }} />}
    {__DEV__ && <>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t.panel}</Text>
      {!recording && !processing && !handingOff &&
        <Button label={t.start} variant="secondary" disabled={conversational || !ready || !engine?.isAvailable() ||
          audio.micPermission !== true || audio.recordingBusy ||
          audio.playerStatus.playing || assistant.speechStatus === 'speaking' || !snapshot.released || snapshot.phase !== 'idle'}
          onPress={() => { void controller.current?.start(); }} />}
      <Text style={styles.body}>{engine?.isAvailable() ? t.available : t.unavailable}</Text>
      <Text style={styles.body}>{audio.micPermission === null ? t.checking : audio.micPermission ? t.allowed : t.denied}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{t.detections} {snapshot.count}</Text>
      <Text style={styles.body}>{snapshot.released ? t.released : t.owned}</Text>
      <Button label={t.stop} variant="secondary" disabled={snapshot.released && snapshot.phase === 'idle'}
        onPress={() => {
          autoEnabled.current = false;
          setAuto(false);
          void controller.current?.stop();
        }} />

    </>}
  </Card>;
}
