import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, Switch, Text, TextInput, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { isSpeechActive, speakToCompletion } from '../services/speechService';
import { ApiError, RequestTimeoutError, askWalklin, hasCameraFrame, isInactiveSessionError, transcribeAudio } from '../services/walklinApi';
import { createConversation, initialConversation, type ConversationIssue, type ConversationPhase, type ConversationSession } from '../services/conversation';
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
    wakeErrors: {
      engine: 'The wake-word engine failed. Retry hands-free listening or use Ask Walklin.',
      audio: 'Hands-free listening could not use the microphone. Try again.',
      runtime: 'Hands-free listening could not start. Try again.',
      recorder: 'Could not start recording your question. Try again.',
      permission: 'Allow microphone access in Android settings to use hands-free listening.',
    },
    retryWake: 'Retry hands-free listening',
    release: 'Retry microphone release', handoff: 'Getting the microphone ready',
    replay: 'Replay answer', question: 'Your question', answer: 'Walklin’s answer', cloud: 'Allow Gemini for the next question',
    issues: {
      silence: 'No speech detected. Try asking again.', recording: 'Recording failed. Try again.',
      transcription: 'Could not understand the recording. Ask again or type your question.',
      frame: 'Point the camera at your subject, then try again.',
      question: 'Walklin could not answer. Try a short question about visible objects or text.',
      playback: 'Voice playback was interrupted.', timeout: 'The request timed out. Try again.',
      authentication: 'Pair this phone again.', forbidden: aiCopy.English.forbidden,
      askUnavailable: 'Ask Walklin is unavailable on the connected server. You can keep using the camera and retry when the service is available.',
      service: 'The question service is temporarily unavailable.',
    },
  },
  French: {
    ask: 'Demander à Walklin', finish: 'Arrêter l’enregistrement', listen: 'À l’écoute', finishWait: 'Finalisation de l’enregistrement',
    transcribe: 'Compréhension', analyze: 'Analyse', speak: 'Lecture de la réponse', prompt: 'Je vous écoute.',
    wake: 'À l’écoute de Hey Walklin', wakeStarting: 'Activation de l’écoute', paused: 'Écoute du mot d’activation suspendue',
    permission: 'Autoriser le microphone', cameraPermission: 'Autoriser la caméra pour la commande vocale', unavailable: 'Mot d’activation indisponible sur cet appareil.',
    wakeErrors: {
      engine: 'Le moteur de détection du mot d’activation a échoué. Réessayez ou utilisez Demander à Walklin.',
      audio: 'Le mode mains libres n’a pas pu utiliser le microphone. Réessayez.',
      runtime: 'Le mode mains libres n’a pas pu démarrer. Réessayez.',
      recorder: 'Impossible d’enregistrer votre question. Réessayez.',
      permission: 'Autorisez le microphone dans les paramètres Android pour utiliser le mode mains libres.',
    },
    retryWake: 'Réessayer le mode mains libres',
    release: 'Retenter la libération du microphone', handoff: 'Préparation du microphone',
    replay: 'Relire la réponse', question: 'Votre question', answer: 'Réponse de Walklin', cloud: 'Autoriser Gemini pour la prochaine question',
    issues: {
      silence: 'Aucune parole détectée. Réessayez.', recording: 'Échec de l’enregistrement. Réessayez.',
      transcription: 'Enregistrement incompris. Réessayez ou saisissez votre question.',
      frame: 'Orientez la caméra vers le sujet, puis réessayez.',
      question: 'Walklin n’a pas pu répondre. Posez une question courte sur un objet visible ou un texte.',
      playback: 'Lecture audio interrompue.', timeout: 'Le délai a expiré. Réessayez.',
      authentication: 'Associez de nouveau ce téléphone.', forbidden: aiCopy.French.forbidden,
      askUnavailable: 'Ask Walklin est indisponible sur le serveur connecté. Vous pouvez continuer à utiliser la caméra et réessayer lorsque le service sera disponible.',
      service: 'Le service de questions est temporairement indisponible.',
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
  const sessionId = assistant.activeSession?.session_id ?? null;
  const [consentSession, setConsentSession] = useState<string | null>(null);
  const [handsFreeSession, setHandsFreeSession] = useState<string | null>(null);
  const consent = sessionId !== null && consentSession === sessionId;
  const handsFree = sessionId !== null && handsFreeSession === sessionId;
  const handsFreeRef = useRef<string | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const latest = useRef({ assistant, preferences, t, ai });
  const consentRef = useRef<string | null>(null);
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
    const canWake = () => {
      const { assistant: a, preferences: p } = latest.current;
      return p.loaded && p.wakeEnabled && handsFreeRef.current === a.activeSession?.session_id && ready() && a.audio.micPermission === true;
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
          const cloudAllowed = allowCloud && consentRef.current === id;
          consentRef.current = null;
          setConsentSession(null);
          const result = await askWalklin(id, token, question, cloudAllowed, signal);
          return result;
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
    function classify(error: unknown, phase: ConversationPhase): ConversationIssue {
      if (error instanceof RequestTimeoutError || (error instanceof ApiError && error.status === 504)) return 'timeout';
      if (error instanceof ApiError) {
        if (error.status === 401) {
          latest.current.assistant.invalidateAuthentication();
          return 'authentication';
        }
        if (isInactiveSessionError(error)) {
          const { assistant: a, ai: labels } = latest.current;
          if (a.activeSession && a.pairedDevice)
            a.acknowledgeEndedSession(a.activeSession.session_id, a.pairedDevice.access_token, labels.ended);
          return 'question';
        }
        if (error.code === 'stale_frame' || error.code === 'no_frame') return 'frame';
        if (error.status === 403) return 'forbidden';
        if (error.code === 'ask_unavailable') return 'askUnavailable';
        if (error.status === 404 || error.status >= 500 || error.status === 429) return 'service';
      }
      if (phase === 'transcribing') return 'transcription';
      if (phase === 'finishing') return 'recording';
      return phase === 'speaking' ? 'playback' : 'question';
    }
    const instance = createWakeController({
      engine,
      canRecord: () => allowed() && ready(),
      eligibility: () => canWake() && allowed() ? 'ready' : 'busy',
      record: async (release, current, automatic) => {
        if (!current() || !ready()) return false;
        if (automatic) {
          const { activeSession, pairedDevice } = latest.current.assistant;
          if (!activeSession || !pairedDevice) return false;
          const id = activeSession.session_id;
          const token = pairedDevice.access_token;
          const ownsPrompt = () => ready() && latest.current.assistant.ownsActiveCamera(id, token);
          const response = new AbortController();
          prompt = response;
          const { t: labels, preferences: p } = latest.current;
          try {
            await waitForFrame(id, token, response.signal);
            if (response.signal.aborted || !current() || !ownsPrompt()) return false;
            await speak({ answer: labels.prompt, language: p.language === 'French' ? 'fr' : 'en' }, response.signal);
          } catch (error) {
            if (response.signal.aborted || !current() || !ownsPrompt()) return false;
            const issue = classify(error, 'recording');
            if (alive && ready()) setTurn(previous => ({ ...previous, issue: issue === 'question' ? 'frame' : issue }));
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
          state.error !== 'runtime' && state.error !== 'engine' && state.error !== 'audio' && state.error !== 'permission';
      },
      arm: () => { void instance.start(); },
      publish: value => { if (alive) setTurn(value); },
      reportTiming: timingEnabled ? metric => console.info('[Walklin conversation timing]', metric) : undefined,
      classify,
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
      consentRef.current = null;
      setConsentSession(null);
    };
  }, []));

  const id = sessionId;
  const token = assistant.pairedDevice?.access_token;
  useLayoutEffect(() => () => {
    conversation.current?.reset();
    consentRef.current = null;
    setConsentSession(null);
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
    {ready && engine?.isAvailable() && <View style={styles.row}>
      <Text style={[styles.body, { flex: 1 }]}>{preferences.language === 'French' ? 'Mode mains libres' : 'Hands-Free Mode'}</Text>
      <Switch accessibilityLabel={preferences.language === 'French' ? 'Activer le mode mains libres' : 'Enable Hands-Free Mode'}
        value={handsFree} onValueChange={value => {
          handsFreeRef.current = value ? id : null;
          setHandsFreeSession(value ? id ?? null : null);
          if (!value) { conversation.current?.cancel(); void controller.current?.stop(); }
          else if (ready && preferences.wakeEnabled && audio.micPermission === true) void controller.current?.start();
        }} />
    </View>}
    {!busy && wakeStatus !== '' && <Text accessibilityLiveRegion="polite" style={styles.body}>{wakeStatus}</Text>}
    {ready && handsFree && preferences.wakeEnabled && engine?.isAvailable() && audio.micPermission !== true &&
      <Button label={t.permission} variant="secondary" disabled={audio.recordingBusy} onPress={() => { void audio.requestMicPermission(); }} />}
    {ready && handsFree && preferences.wakeEnabled && engine?.isAvailable() && audio.micPermission !== true &&
      <Button label={assistant.permission?.canAskAgain === false ? shared.openSettings : t.cameraPermission} variant="secondary"
        onPress={() => { void (assistant.permission?.canAskAgain === false ? Linking.openSettings() : assistant.requestPermission()).catch(() => {}); }} />}
    {(busy && (turn.phase !== 'idle' || transitioning || startingMic)) &&
      <Button label={shared.cancel} variant="secondary" onPress={() => actions.current?.cancel()} />}
    {audio.audioError && <Notice text={shared[audio.audioError]} error />}
    {(audio.needsRecordingCleanup() || wake.error === 'release') && <Button label={t.release} variant="secondary" onPress={() => {
      void controller.current?.stop();
      void audio.cancelRecording();
    }} />}
    {wake.error && wake.error in t.wakeErrors && !audio.audioError &&
      <Notice text={t.wakeErrors[wake.error as keyof typeof t.wakeErrors]} error />}
    {(wake.error === 'runtime' || wake.error === 'engine' || wake.error === 'audio') && handsFree && preferences.wakeEnabled &&
      <Button label={t.retryWake} variant="secondary" onPress={() => { void controller.current?.start(); }} />}
    {ready && <>
      {turn.question !== '' && <Text selectable style={styles.body}>{t.question}{'\n'}{turn.question}</Text>}
      {turn.answer && <Text selectable accessibilityLiveRegion={preferences.voiceFeedbackEnabled ? 'none' : 'polite'} style={styles.sectionTitle}>{t.answer}{'\n'}{turn.answer.answer}</Text>}
      {turn.answer?.uncertainty && <Text selectable style={styles.body}>{preferences.language === 'French' ? 'Incertitude : ' : 'Uncertainty: '}{turn.answer.uncertainty}</Text>}
      {turn.answer?.cloud_used && <Text style={styles.body}>{ai.cloudUsed}</Text>}
      {turn.issue && <Notice text={t.issues[turn.issue]} error={turn.issue !== 'silence'} />}
      {turn.retryable && <Button label={ai.retry} variant="secondary" disabled={busy} onPress={() => actions.current?.retry()} />}
      {turn.answer && preferences.voiceFeedbackEnabled && <Button label={t.replay} variant="secondary" disabled={busy} onPress={() => actions.current?.replay()} />}
      <TextInput style={styles.input} accessibilityLabel={ai.question} placeholder={ai.question} placeholderTextColor={styles.body.color}
        maxLength={300} value={draft} onChangeText={setDraft} editable={!busy} returnKeyType="send" onSubmitEditing={() => actions.current?.submit(draft)} />
      <Button label={ai.questions} variant="secondary" disabled={busy || !draft.trim()} onPress={() => actions.current?.submit(draft)} />
      <View style={styles.row}><Text style={[styles.body, { flex: 1 }]}>{ai.cloud}</Text>
        <Switch accessibilityLabel={t.cloud} value={consent} disabled={busy && !consent} onValueChange={value => {
          consentRef.current = value ? id ?? null : null;
          setConsentSession(value ? id ?? null : null);
          if (!value && turn.phase === 'asking') actions.current?.cancel();
        }} /></View>
    </>}
  </Card>;
}
