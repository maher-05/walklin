import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, Switch, Text, TextInput, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { isSpeechActive, speakToCompletion } from '../services/speechService';
import { ApiError, RequestTimeoutError, askGroundedQuestion, askVisualQuestion, hasCameraFrame, transcribeAudio } from '../services/walklinApi';
import { createConversation, initialConversation, type ConversationSession } from '../services/conversation';
import { registerWakeAudioGuard } from '../services/wakeAudioGuard';
import { createWakeController, initialWakeState, type WakeEngine } from '../services/wakeWord';
import aiCopy from '../constants/aiCopy';
import copy from '../constants/copy';
import { Button, Card, Notice, styles } from './ui';

const engine = Platform.OS === 'android'
  ? requireOptionalNativeModule<WakeEngine>('WalklinWakeWord')
  : null;
const timingEnabled = __DEV__ && typeof process !== 'undefined' && process.env.EXPO_PUBLIC_WALKLIN_TIMING === '1';
const now = () => typeof performance === 'undefined' ? Date.now() : performance.now();
const waitForUpdate = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));

const text = {
  English: {
    ask: 'Ask Walklin', finish: 'Stop recording', listen: 'Listening', finishWait: 'Finishing recording',
    transcribe: 'Understanding', analyze: 'Analyzing', speak: 'Speaking', prompt: 'I’m listening.',
    wake: 'Listening for Hey Walklin', wakeStarting: 'Starting wake-word listening', paused: 'Wake-word listening paused',
    permission: 'Allow microphone', cameraPermission: 'Allow camera for voice activation', unavailable: 'Wake word unavailable on this device.',
    wakeError: 'Could not start the microphone. Check permissions and try again.',
    release: 'Retry microphone release', handoff: 'Getting the microphone ready',
    replay: 'Replay answer', question: 'Your question', answer: 'Walklin’s answer', cloud: 'Allow Gemini for the next question',
    issues: {
      silence: 'No speech detected. Try asking again.', recording: 'Recording failed. Try again.',
      transcription: 'Could not understand the recording. Ask again or type your question.',
      frame: 'Point the camera at your subject, then try again.',
      question: 'Walklin could not answer. Try a short question about visible objects or text.',
      playback: 'Voice playback was interrupted.', timeout: 'The request timed out. Try again.',
      authentication: 'Pair this phone again.', service: 'The question service is temporarily unavailable.',
    },
  },
  French: {
    ask: 'Demander à Walklin', finish: 'Arrêter l’enregistrement', listen: 'À l’écoute', finishWait: 'Finalisation de l’enregistrement',
    transcribe: 'Compréhension', analyze: 'Analyse', speak: 'Lecture de la réponse', prompt: 'Je vous écoute.',
    wake: 'À l’écoute de Hey Walklin', wakeStarting: 'Activation de l’écoute', paused: 'Écoute du mot d’activation suspendue',
    permission: 'Autoriser le microphone', cameraPermission: 'Autoriser la caméra pour la commande vocale', unavailable: 'Mot d’activation indisponible sur cet appareil.',
    wakeError: 'Impossible d’activer le microphone. Vérifiez les autorisations et réessayez.',
    release: 'Retenter la libération du microphone', handoff: 'Préparation du microphone',
    replay: 'Relire la réponse', question: 'Votre question', answer: 'Réponse de Walklin', cloud: 'Autoriser Gemini pour la prochaine question',
    issues: {
      silence: 'Aucune parole détectée. Réessayez.', recording: 'Échec de l’enregistrement. Réessayez.',
      transcription: 'Enregistrement incompris. Réessayez ou saisissez votre question.',
      frame: 'Orientez la caméra vers le sujet, puis réessayez.',
      question: 'Walklin n’a pas pu répondre. Posez une question courte sur un objet visible ou un texte.',
      playback: 'Lecture audio interrompue.', timeout: 'Le délai a expiré. Réessayez.',
      authentication: 'Associez de nouveau ce téléphone.', service: 'Le service de questions est temporairement indisponible.',
    },
  },
} as const;

export default function WakeWordControls() {
  const { assistant, preferences } = useWalklin();
  const t = text[preferences.language];
  const shared = copy[preferences.language];
  const ai = aiCopy[preferences.language];
  const [wake, setWake] = useState(initialWakeState);
  const [turn, setTurn] = useState(initialConversation);
  const [draft, setDraft] = useState('');
  const [consent, setConsent] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const latest = useRef({ assistant, preferences, t, ai });
  const consentRef = useRef(false);
  const focused = useRef(false);
  const controller = useRef<ReturnType<typeof createWakeController> | null>(null);
  const conversation = useRef<ReturnType<typeof createConversation> | null>(null);
  const actions = useRef<{ cancel: () => void; submit: (draft: string) => void; retry: () => void; replay: () => void } | null>(null);
  useLayoutEffect(() => { latest.current = { assistant, preferences, t, ai }; }, [assistant, preferences, t, ai]);

  useLayoutEffect(() => {
    let windowFocused = true;
    let transition: AbortController | null = null;
    let prompt: AbortController | null = null;
    let alive = true;
    let confirmedFrameSession: string | null = null;
    const foreground = () => focused.current && windowFocused && AppState.currentState === 'active';
    const ready = () => {
      const a = latest.current.assistant;
      return foreground() && a.state === 'active' && !!a.activeSession && !!a.pairedDevice &&
        a.ownsActiveCamera(a.activeSession.session_id, a.pairedDevice.access_token);
    };
    const standby = () => {
      const a = latest.current.assistant;
      return foreground() && !!a.pairedDevice && !a.activeSession && a.permission?.granted === true &&
        (a.state === 'inactive' || a.state === 'stopped' || a.state === 'error');
    };
    const canWake = () => {
      const { assistant: a, preferences: p } = latest.current;
      return p.loaded && p.wakeEnabled && a.audio.micPermission === true && (ready() || standby());
    };
    const allowed = () => !transition && !session.active() && !latest.current.assistant.audio.hasActiveAudio() && !isSpeechActive();
    const waitForFrame = async (id: string, token: string, signal: AbortSignal) => {
      if (confirmedFrameSession === id) return;
      const startedAt = now();
      while (!signal.aborted && ready() && now() - startedAt < 4000) {
        if (await hasCameraFrame(id, token, signal)) {
          if (!signal.aborted && ready()) confirmedFrameSession = id;
          return;
        }
        await waitForUpdate(300);
      }
      throw new ApiError(409, 'no_frame');
    };
    const speak = (answer: { answer: string; language: string }, signal: AbortSignal) => {
      if (!latest.current.preferences.voiceFeedbackEnabled) return Promise.resolve(true);
      if (latest.current.assistant.audio.hasActiveAudio() || isSpeechActive()) return Promise.resolve(false);
      return speakToCompletion(answer.answer, answer.language.toLowerCase().startsWith('fr') ? 'french' : 'english', signal);
    };
    const turnApi = (allowCloud: boolean): ConversationSession | null => {
      const { activeSession, pairedDevice } = latest.current.assistant;
      if (!ready() || !activeSession || !pairedDevice) return null;
      const id = activeSession.session_id;
      const token = pairedDevice.access_token;
      return {
        transcribe: (uri, signal) => transcribeAudio(id, token, uri, signal),
        ask: async (question, signal) => {
          await waitForFrame(id, token, signal);
          if (signal.aborted || !ready()) throw new ApiError(409, 'no_frame');
          // Consent is consumed only when a visual request actually starts.
          const cloudAllowed = allowCloud && consentRef.current;
          if (cloudAllowed && !signal.aborted) {
            consentRef.current = false;
            setConsent(false);
            return askVisualQuestion(id, token, question, true, signal);
          }
          return askGroundedQuestion(id, token, question, signal);
        },
        speak,
        command: async (question, signal) => {
          const command = question.toLowerCase().trim().replace(/[.!?]+$/, '').trim();
          if (/^(stop (the )?(camera|assistant)|goodbye walklin|au revoir walklin|arrête (la caméra|l’assistant))$/u.test(command)) {
            await latest.current.assistant.handleMainPress('stop');
            return true;
          }
          if (/^(repeat (that|the answer)|répète (ça|la réponse))$/u.test(command)) {
            const answer = session.latestAnswer();
            if (answer) await speak(answer, signal);
            return true;
          }
          return false;
        },
      };
    };
    const instance = createWakeController({
      engine,
      canRecord: () => allowed() && (ready() || (canWake() && standby())),
      eligibility: () => canWake() && allowed() ? 'ready' : 'busy',
      record: async (release, current, automatic) => {
        const fromStandby = automatic && standby();
        if (fromStandby) {
          const startedAt = now();
          await latest.current.assistant.handleMainPress('wake');
          while (current() && foreground() && !ready() && now() - startedAt < 65000) {
            const a = latest.current.assistant;
            if (a.state === 'error' || !a.pairedDevice || a.state === 'stopping') return false;
            await waitForUpdate();
          }
        }
        if (!current() || !ready()) return false;
        if (automatic) {
          const response = new AbortController();
          prompt = response;
          const { t: labels, preferences: p } = latest.current;
          try {
            const { assistant: a } = latest.current;
            if (!a.activeSession || !a.pairedDevice) return false;
            await waitForFrame(a.activeSession.session_id, a.pairedDevice.access_token, response.signal);
            if (response.signal.aborted || !current() || !ready()) return false;
            await speak({ answer: labels.prompt, language: p.language === 'French' ? 'fr' : 'en' }, response.signal);
          } catch (error) {
            if (response.signal.aborted || !current()) return false;
            if (error instanceof ApiError && error.status === 401) latest.current.assistant.invalidateAuthentication();
            if (alive) setTurn(previous => ({ ...previous, issue: 'frame' }));
            return false;
          } finally {
            if (prompt === response) prompt = null;
          }
        }
        if (!current() || !ready()) return false;
        const { audio } = latest.current.assistant;
        const started = await audio.startRecording(release, () => current() && ready());
        if (!started) return false;
        const api = current() ? turnApi(true) : null;
        const began = api && session.begin({
          status: () => {
            const sample = latest.current.assistant.audio.recorderState;
            return { isRecording: audio.audioRecorder.isRecording, durationMillis: sample.durationMillis, metering: sample.metering };
          },
          finish: audio.stopRecording,
          cancel: audio.cancelRecording,
        }, api, automatic);
        if (!began) await audio.cancelRecording();
        return !!began;
      },
      publish: value => { if (alive) setWake(value); },
    });
    const session = createConversation({
      ready,
      now,
      canArm: () => {
        const state = instance.snapshot();
        return canWake() && allowed() && !!engine?.isAvailable() && state.phase === 'idle' && state.released &&
          state.error !== 'runtime' && state.error !== 'permission';
      },
      arm: () => { void instance.start(); },
      publish: value => { if (alive) setTurn(value); },
      reportTiming: timingEnabled ? metric => console.info('[Walklin conversation timing]', metric) : undefined,
      classify: (error, phase) => {
        if (error instanceof RequestTimeoutError || (error instanceof ApiError && error.status === 504)) return 'timeout';
        if (error instanceof ApiError) {
          if (error.status === 401) {
            latest.current.assistant.invalidateAuthentication();
            return 'authentication';
          }
          if (error.code === 'session_ended' || error.status === 404) {
            const { assistant: a, ai: labels } = latest.current;
            if (a.activeSession && a.pairedDevice)
              a.acknowledgeEndedSession(a.activeSession.session_id, a.pairedDevice.access_token, labels.ended);
            return 'question';
          }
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
    const release = async () => {
      prompt?.abort();
      return instance.stop();
    };
    const cancel = () => {
      transition?.abort();
      session.cancel();
      void release();
    };
    const runAfterRelease = async (work: (signal: AbortSignal) => Promise<void> | void) => {
      if (!ready() || !allowed() || instance.snapshot().phase === 'acquiring') return;
      const request = new AbortController();
      transition = request;
      setTransitioning(true);
      try {
        if (await release() && !request.signal.aborted && ready()) await work(request.signal);
      } finally {
        transition = null;
        if (alive) setTransitioning(false);
      }
    };
    actions.current = {
      cancel,
      submit: draft => { void runAfterRelease(() => {
        const api = turnApi(true);
        if (api && session.submit(draft, api)) setDraft('');
      }); },
      retry: () => { void runAfterRelease(() => {
        const api = turnApi(false);
        if (api) session.retry(api);
      }); },
      replay: () => { void runAfterRelease(async signal => {
        const answer = session.latestAnswer();
        if (answer) await speak(answer, signal);
      }); },
    };
    const tick = () => {
      const phase = instance.snapshot().phase;
      if (!canWake() && (phase === 'starting' || phase === 'listening')) void instance.stop();
      session.tick();
    };
    const timer = setInterval(tick, 200);
    const event = engine?.addListener('onWakeState', instance.onEvent);
    const appState = AppState.addEventListener('change', next => { if (next !== 'active') cancel(); });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => { windowFocused = false; cancel(); }) : null;
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', () => { windowFocused = true; }) : null;
    const unregister = registerWakeAudioGuard(async () => {
      // The ready prompt already owns this handoff and only needs native release.
      const released = await (prompt ? instance.release() : release());
      if (released && !alive) unregister();
      return released;
    });
    return () => {
      alive = false;
      clearInterval(timer);
      event?.remove();
      appState.remove();
      blur?.remove();
      focus?.remove();
      cancel();
      void release().then(released => { if (released) unregister(); });
    };
  }, []);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      actions.current?.cancel();
      consentRef.current = false;
      setConsent(false);
    };
  }, []));

  const id = assistant.activeSession?.session_id;
  const token = assistant.pairedDevice?.access_token;
  useLayoutEffect(() => () => {
    conversation.current?.reset();
    consentRef.current = false;
    setConsent(false);
    setDraft('');
  }, [id, token]);

  if (!assistant.pairedDevice) return null;
  const audio = assistant.audio;
  const ready = assistant.state === 'active' && !!id && !assistant.cameraSwitching;
  const startingMic = wake.phase === 'acquiring' || (audio.recordingBusy && audio.voiceState === 'requestingPermission');
  const recording = turn.phase === 'recording';
  const busy = turn.phase !== 'idle' || transitioning || startingMic || audio.recordingBusy || isSpeechActive();
  const stage = ({ idle: startingMic ? t.handoff : '', recording: t.listen, finishing: t.finishWait,
    transcribing: t.transcribe, asking: t.analyze, speaking: t.speak })[turn.phase];
  const wakeStatus = !engine?.isAvailable() ? t.unavailable : wake.phase === 'listening' ? t.wake
    : wake.phase === 'starting' ? t.wakeStarting : !preferences.wakeEnabled ? t.paused : '';
  return <Card>
    {ready && <Button label={recording ? t.finish : t.ask} disabled={!recording && (busy || audio.micPermission !== true)}
      onPress={() => recording ? conversation.current?.finish() : void controller.current?.activate()} />}
    {stage !== '' && <Text accessibilityLiveRegion={turn.phase === 'speaking' && preferences.voiceFeedbackEnabled ? 'none' : 'polite'} style={styles.sectionTitle}>{stage}</Text>}
    {!busy && wakeStatus !== '' && <Text accessibilityLiveRegion="polite" style={styles.body}>{wakeStatus}</Text>}
    {(ready || preferences.wakeEnabled && engine?.isAvailable()) && audio.micPermission !== true &&
      <Button label={t.permission} variant="secondary" disabled={audio.recordingBusy} onPress={() => { void audio.requestMicPermission(); }} />}
    {!id && preferences.wakeEnabled && engine?.isAvailable() && !assistant.permission?.granted &&
      <Button label={assistant.permission?.canAskAgain === false ? shared.openSettings : t.cameraPermission} variant="secondary"
        onPress={() => { void (assistant.permission?.canAskAgain === false ? Linking.openSettings() : assistant.requestPermission()).catch(() => {}); }} />}
    {(busy && (turn.phase !== 'idle' || transitioning || startingMic)) &&
      <Button label={shared.cancel} variant="secondary" onPress={() => actions.current?.cancel()} />}
    {audio.audioError && <Notice text={shared[audio.audioError]} error />}
    {(audio.needsRecordingCleanup() || wake.error === 'release') && <Button label={t.release} variant="secondary" onPress={() => {
      void controller.current?.stop();
      void audio.cancelRecording();
    }} />}
    {(wake.error === 'runtime' || wake.error === 'recorder') && !audio.audioError && <Notice text={t.wakeError} error />}
    {wake.error === 'runtime' && preferences.wakeEnabled && <Button label={shared.retry} variant="secondary" onPress={() => { void controller.current?.start(); }} />}
    {ready && <>
      {turn.question !== '' && <Text selectable style={styles.body}>{t.question}{'\n'}{turn.question}</Text>}
      {turn.answer && <Text selectable accessibilityLiveRegion={preferences.voiceFeedbackEnabled ? 'none' : 'polite'} style={styles.sectionTitle}>{t.answer}{'\n'}{turn.answer.answer}</Text>}
      {turn.answer?.cloud_used && <Text style={styles.body}>{ai.cloudUsed}</Text>}
      {turn.issue && <Notice text={t.issues[turn.issue]} error={turn.issue !== 'silence'} />}
      {turn.retryable && <Button label={shared.retry} variant="secondary" disabled={busy} onPress={() => actions.current?.retry()} />}
      {turn.answer && preferences.voiceFeedbackEnabled && <Button label={t.replay} variant="secondary" disabled={busy} onPress={() => actions.current?.replay()} />}
      <TextInput style={styles.input} accessibilityLabel={ai.question} placeholder={ai.question} placeholderTextColor={styles.body.color}
        maxLength={300} value={draft} onChangeText={setDraft} editable={!busy} returnKeyType="send" onSubmitEditing={() => actions.current?.submit(draft)} />
      <Button label={ai.questions} variant="secondary" disabled={busy || !draft.trim()} onPress={() => actions.current?.submit(draft)} />
      <View style={styles.row}><Text style={[styles.body, { flex: 1 }]}>{ai.cloud}</Text>
        <Switch accessibilityLabel={t.cloud} value={consent} disabled={busy && !consent} onValueChange={value => {
          consentRef.current = value;
          setConsent(value);
          if (!value && turn.phase === 'asking') actions.current?.cancel();
        }} /></View>
    </>}
  </Card>;
}
