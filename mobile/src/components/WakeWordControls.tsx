import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Text } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { isSpeechActive } from '../services/speechService';
import { registerWakeAudioGuard } from '../services/wakeAudioGuard';
import { createWakeController, initialWakeState, type WakeEngine } from '../services/wakeWord';
import copy from '../constants/copy';
import { Button, Card, Notice, styles } from './ui';

const engine = __DEV__ && Platform.OS === 'android'
  ? requireOptionalNativeModule<WakeEngine>('WalklinWakeWord')
  : null;

const text = {
  English: {
    ask: 'Ask a question', finish: 'Finish recording', panel: 'Wake-word testing',
    recordingQuestion: 'Listening to your question...', finishing: 'Finishing recording...',
    next: 'Recording saved on this phone. Open the recording tools, tap Transcribe recording, then review the text and submit your question.',
    openTools: 'Open recording tools',
    available: 'Wake engine available', unavailable: 'Wake engine unavailable. Use Ask a question.',
    allowed: 'Microphone permission granted', denied: 'Microphone permission denied',
    checking: 'Checking microphone permission', permission: 'Allow microphone',
    start: 'Start wake listener', stop: 'Stop wake listener',
    idle: 'Wake listener stopped', starting: 'Starting wake listener', listening: 'Listening for Hey Walklin',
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
    openTools: 'Ouvrir les outils d’enregistrement',
    available: 'Détecteur disponible', unavailable: 'Détecteur indisponible. Utilisez Poser une question.',
    allowed: 'Autorisation du microphone accordée', denied: 'Autorisation du microphone refusée',
    checking: 'Vérification de l’autorisation du microphone', permission: 'Autoriser le microphone',
    start: 'Démarrer la détection', stop: 'Arrêter la détection',
    idle: 'Détection arrêtée', starting: 'Démarrage de la détection', listening: 'À l’écoute de Hey Walklin',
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
  const latest = useRef(assistant);
  const focused = useRef(false);
  useLayoutEffect(() => { latest.current = assistant; }, [assistant]);

  useLayoutEffect(() => {
    const ready = () => {
      const a = latest.current;
      return focused.current && AppState.currentState === 'active' && a.state === 'active' &&
        !!a.activeSession && !!a.pairedDevice &&
        a.ownsActiveCamera(a.activeSession.session_id, a.pairedDevice.access_token);
    };
    const instance = createWakeController({
      engine,
      canRecord: () => ready() && !latest.current.audio.recordingBusyRef.current &&
        !latest.current.audio.audioRecorder.isRecording,
      eligibility: () => {
        const { audio } = latest.current;
        if (!ready() || audio.hasActiveAudio() || isSpeechActive()) return 'busy';
        return audio.micPermission === true ? 'ready' : 'permission';
      },
      record: (release, current) => latest.current.audio.startRecording(release, current),
      publish: value => { if (controller.current === instance) setStatus(value); },
    });
    controller.current = instance;
    const event = engine?.addListener('onWakeState', instance.onEvent);
    const appState = AppState.addEventListener('change', next => {
      if (next !== 'active') void instance.stop();
    });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => { void instance.stop(); }) : null;
    const stop = async () => {
      const released = await instance.stop();
      if (released && controller.current !== instance) unregister();
      return released;
    };
    const unregister = registerWakeAudioGuard(stop);
    return () => {
      controller.current = null;
      event?.remove();
      appState.remove();
      blur?.remove();
      void stop();
    };
  }, []);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; void controller.current?.stop(); };
  }, []));

  const sessionId = assistant.activeSession?.session_id;
  useLayoutEffect(() => {
    const current = controller.current;
    return () => { void current?.stop(); };
  }, [sessionId]);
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
  const saved = audio.voiceState === 'completed' && !!audio.recordingUri;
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
        <Text accessibilityLabel={`${shared.duration}: ${elapsed}`} style={styles.label}>{elapsed} / 02:00</Text>
        <Button label={t.finish} disabled={audio.recordingBusy} onPress={() => { void audio.stopRecording(); }} />
      </> : handingOff ? <Text accessibilityLiveRegion="polite" style={styles.sectionTitle}>{t.acquiring}</Text>
      : <Button label={t.ask} variant={__DEV__ ? 'secondary' : 'primary'}
        disabled={audio.recordingBusy || !ready} onPress={() => { void controller.current?.activate(); }} />}
    {(!processing && (recording || handingOff)) && <Button label={shared.cancelRecording} variant="secondary" onPress={() => {
      void controller.current?.stop();
      void audio.cancelRecording();
    }} />}
    {notice && <Notice text={notice} error />}
    {saved && <>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{t.next}</Text>
      <Button label={t.openTools} variant="secondary" onPress={openRecorder} />
    </>}
  </>;

  return <Card>
    {!__DEV__ && questionControls}
    {__DEV__ && <>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t.panel}</Text>
      {!recording && !processing && !handingOff &&
        <Button label={t.start} variant="secondary" disabled={!ready || !engine?.isAvailable() ||
          audio.micPermission !== true || audio.recordingBusy ||
          audio.playerStatus.playing || assistant.speechStatus === 'speaking' || !snapshot.released || snapshot.phase !== 'idle'}
          onPress={() => { void controller.current?.start(); }} />}
      {questionControls}
      <Text style={styles.body}>{engine?.isAvailable() ? t.available : t.unavailable}</Text>
      <Text style={styles.body}>{audio.micPermission === null ? t.checking : audio.micPermission ? t.allowed : t.denied}</Text>
      {audio.micPermission !== true && <Button label={t.permission} variant="secondary"
        disabled={audio.recordingBusy} onPress={() => { void audio.requestMicPermission(); }} />}
      {!recording && !processing && !handingOff &&
        <Text accessibilityLiveRegion="polite" style={styles.body}>{t[snapshot.phase]}</Text>}
      <Text accessibilityLiveRegion="polite" style={styles.body}>{t.detections} {snapshot.count}</Text>
      <Text style={styles.body}>{snapshot.released ? t.released : t.owned}</Text>
      <Button label={t.stop} variant="secondary" disabled={snapshot.released && snapshot.phase === 'idle'}
        onPress={() => { void controller.current?.stop(); }} />
    </>}
  </Card>;
}
