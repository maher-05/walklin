import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AudioModule, useAudioRecorder, useAudioRecorderState, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { releaseWakeAudio } from '../services/wakeAudioGuard';
import { stopSpeaking, type SpeechStatus } from '../services/speechService';
import type { Language, VoiceAssistantState } from '../types/assistant';
type Runtime = { mountedRef: { current: boolean }; operationRef: { current: boolean }; generationRef: { current: number } };
type AudioError = 'permissionDenied' | 'permissionError' | 'recordingStartError' | 'recordingStopError' | 'recordingMissing' | 'playbackError' | 'audioModeError';
type RecordingState = Exclude<VoiceAssistantState, 'speaking'>;

export function useLocalAudio({ mountedRef, operationRef, generationRef }: Runtime, selectedLanguage: Language, speechStatus: SpeechStatus = 'idle') {
  const [recordingBusy, setRecordingBusy] = useState(false);
  const recordingBusyRef = useRef(false);
  const recordingModeNeedsReset = useRef(false);
  const recorderStopUnconfirmed = useRef(false);
  const recordingAttemptRef = useRef(0);
  const [recordingState, setRecordingStateValue] = useState<RecordingState>('idle');
  const recordingStateRef = useRef<RecordingState>('idle');
  const setRecordingState = useCallback((value: RecordingState) => {
    recordingStateRef.current = value;
    setRecordingStateValue(value);
  }, []);
  const [audioError, setAudioError] = useState<AudioError | null>(null);
  const [micPermission, setMicPermission] = useState<boolean | null>(null);
  const audioRecorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const recorderState = useAudioRecorderState(audioRecorder, 200);
  const [recordingUri, setRecordingUri] = useState<string | null>(null);
  const audioPlayer = useAudioPlayer(null);
  const playerStatus = useAudioPlayerStatus(audioPlayer);
  const playbackStarting = useRef(false);
  const playbackAttempt = useRef(0);
  const pausePlayback = useCallback(() => {
    playbackAttempt.current++;
    playbackStarting.current = false;
    audioPlayer.pause();
  }, [audioPlayer]);
  useEffect(() => {
    if (playerStatus.playing || playerStatus.didJustFinish) playbackStarting.current = false;
  }, [playerStatus.playing, playerStatus.didJustFinish]);

  const needsRecordingCleanup = () => recordingModeNeedsReset.current || recorderStopUnconfirmed.current;
  const privateOwner = useRef<symbol | null>(null);
  const privateDiscard = useRef<((uri: string) => void) | null>(null);
  const hasActiveAudio = () => privateOwner.current !== null || recordingBusyRef.current || needsRecordingCleanup() || audioRecorder.isRecording ||
    playbackStarting.current || audioPlayer.playing || playerStatus.playing;
  function reserveRecording(discard: (uri: string) => void) {
    if (operationRef.current || hasActiveAudio()) return null;
    const owner = Symbol();
    privateOwner.current = owner;
    privateDiscard.current = discard;
    return { owner, release: () => {
      if (privateOwner.current === owner) { privateOwner.current = null; privateDiscard.current = null; }
    } };
  }

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void AudioModule.getRecordingPermissionsAsync().then(status => {
        if (alive && mountedRef.current) setMicPermission(status.granted);
      }).catch(() => {
        if (alive && mountedRef.current) setMicPermission(false);
      });
    };
    refresh();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') refresh(); });
    return () => { alive = false; subscription.remove(); };
  }, [mountedRef]);

  const setMode = useCallback(async (attempt: number) => {
    try {
      await setAudioModeAsync({ allowsRecording: false });
      recordingModeNeedsReset.current = false;
      return true;
    } catch {
      recordingModeNeedsReset.current = true;
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('audioModeError');
      }
      return false;
    }
  }, [mountedRef, setRecordingState]);

  const requestMicPermission = useCallback(async () => {
    if (privateOwner.current || recordingBusyRef.current || operationRef.current) return false;
    const attempt = ++recordingAttemptRef.current;
    recordingBusyRef.current = true;
    if (mountedRef.current) {
      setRecordingBusy(true);
      setRecordingState('requestingPermission');
      setAudioError(null);
    }
    try {
      const status = await AudioModule.requestRecordingPermissionsAsync();
      if (!mountedRef.current || recordingAttemptRef.current !== attempt) return false;
      setMicPermission(status.granted);
      if (!status.granted) {
        setRecordingState('error');
        setAudioError('permissionDenied');
        return false;
      }
      setRecordingState('idle');
      return true;
    } catch {
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('permissionError');
      }
      return false;
    } finally {
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [mountedRef, operationRef, setRecordingState]);

  const releaseRecorder = useCallback(async () => {
    recorderStopUnconfirmed.current = true;
    await audioRecorder.stop();
    recorderStopUnconfirmed.current = false;
  }, [audioRecorder]);

  const startRecording = useCallback(async (beforeRecording = releaseWakeAudio, allowed: () => boolean = () => true, owner: symbol | null = null): Promise<boolean> => {
    if (privateOwner.current !== owner || recordingBusyRef.current || operationRef.current || audioRecorder.isRecording || recorderStopUnconfirmed.current || recordingModeNeedsReset.current) return false;
    const attempt = ++recordingAttemptRef.current;
    const generation = generationRef.current;
    const discard = owner && privateDiscard.current;
    const previousUri = audioRecorder.uri;
    const current = () => mountedRef.current && !operationRef.current &&
      privateOwner.current === owner && recordingAttemptRef.current === attempt && generationRef.current === generation && allowed();
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    setRecordingState('requestingPermission');
    setAudioError(null);
    let prepared = false;
    try {
      if (!await beforeRecording() || !current()) {
        if (current()) { setRecordingState('error'); setAudioError('recordingStartError'); }
        return false;
      }
      if (!micPermission) {
        const status = await AudioModule.requestRecordingPermissionsAsync();
        if (!current()) return false;
        setMicPermission(status.granted);
        if (!status.granted) {
          setRecordingState('error');
          setAudioError('permissionDenied');
          return false;
        }
      }
      if (!current()) return false;
      if (await stopSpeaking() === false) throw new Error('Speech playback did not stop.');
      if (!current()) return false;
      pausePlayback();
      recordingModeNeedsReset.current = true;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await audioRecorder.prepareToRecordAsync();
      prepared = true;
      if (!current()) {
        await releaseRecorder();
        if (discard && audioRecorder.uri && audioRecorder.uri !== previousUri) discard(audioRecorder.uri);
        await setMode(attempt);
        return false;
      }
      audioRecorder.record();
      if (!audioRecorder.isRecording) throw new Error('Recording did not start.');
      if (current()) setRecordingState('listening');
      return current();
    } catch {
      if (current()) {
        setRecordingState('error');
        setAudioError('recordingStartError');
      }
      if (prepared || audioRecorder.isRecording) {
        try { await releaseRecorder(); } catch {
          if (mountedRef.current && recordingAttemptRef.current === attempt) {
            setRecordingState('error');
            setAudioError('recordingStopError');
          }
        }
        if (discard && audioRecorder.uri && audioRecorder.uri !== previousUri && !audioRecorder.isRecording) discard(audioRecorder.uri);
      }
      await setMode(attempt);
      return false;
    } finally {
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [audioRecorder, generationRef, micPermission, mountedRef, operationRef, pausePlayback, releaseRecorder, setMode, setRecordingState]);

  const stopRecording = useCallback(async (owner: symbol | null = null) => {
    if (privateOwner.current !== owner || recordingBusyRef.current || !audioRecorder.isRecording) return;
    const attempt = recordingAttemptRef.current;
    const discard = owner && privateDiscard.current;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    setRecordingState('processing');
    setAudioError(null);
    let completedUri: string | null = null;
    try {
      await releaseRecorder();
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        const uri = audioRecorder.uri;
        if (!owner) setRecordingUri(uri ?? null);
        if (uri) {
          if (!owner) audioPlayer.replace(uri);
          completedUri = uri;
          setRecordingState(owner ? 'idle' : 'completed');
        } else {
          setRecordingState('error');
          setAudioError('recordingMissing');
        }
      }
    } catch {
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('recordingStopError');
      }
    } finally {
      if (!await setMode(attempt)) completedUri = null;
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
    if (mountedRef.current && recordingAttemptRef.current === attempt && completedUri) return completedUri;
    if (discard && audioRecorder.uri && !audioRecorder.isRecording && !recorderStopUnconfirmed.current) discard(audioRecorder.uri);
    return null;
  }, [audioPlayer, audioRecorder, mountedRef, releaseRecorder, setMode, setRecordingState]);

  const cancelRecording = useCallback(async () => {
    const active = recorderStopUnconfirmed.current || recordingModeNeedsReset.current || audioRecorder.isRecording || recordingStateRef.current === 'requestingPermission' || recordingStateRef.current === 'listening' || recordingStateRef.current === 'processing';
    if (!active) return;
    const attempt = ++recordingAttemptRef.current;
    if (mountedRef.current) {
      setRecordingState('cancelled');
      setAudioError(null);
      if (!privateOwner.current) setRecordingUri(null);
    }
    if (recordingBusyRef.current) return;
    const discard = privateDiscard.current;
    const hadRecording = audioRecorder.isRecording || recorderStopUnconfirmed.current;
    recordingBusyRef.current = true;
    if (mountedRef.current) setRecordingBusy(true);
    try {
      if (hadRecording) {
        await releaseRecorder();
        if (discard && audioRecorder.uri) discard(audioRecorder.uri);
      }
    } catch {
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('recordingStopError');
      }
    } finally {
      await setMode(attempt);
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [audioRecorder, mountedRef, releaseRecorder, setMode, setRecordingState]);

  const togglePlayback = useCallback(async () => {
    if (privateOwner.current || audioRecorder.isRecording || recordingBusyRef.current || recorderStopUnconfirmed.current || recordingModeNeedsReset.current || operationRef.current || !recordingUri) return;
    if (playerStatus.playing || audioPlayer.playing || playbackStarting.current) {
      pausePlayback();
      return;
    }
    playbackStarting.current = true;
    const attempt = ++playbackAttempt.current;
    const generation = generationRef.current;
    let started = false;
    try {
      if (!await releaseWakeAudio()) throw new Error('Microphone release pending.');
      await stopSpeaking();
      if (playbackAttempt.current === attempt && mountedRef.current && generationRef.current === generation &&
          !audioRecorder.isRecording && !recordingBusyRef.current && !operationRef.current) {
        audioPlayer.play();
        started = true;
      }
    } catch {
      if (mountedRef.current) {
        setRecordingState('error');
        setAudioError('playbackError');
      }
    } finally {
      if (!started && playbackAttempt.current === attempt) playbackStarting.current = false;
    }
  }, [audioPlayer, audioRecorder, generationRef, mountedRef, operationRef, pausePlayback, playerStatus.playing, recordingUri, setRecordingState]);

  const stopPlayback = useCallback(() => {
    try {
      pausePlayback();
      void audioPlayer.seekTo(0).catch(() => {
        if (mountedRef.current) {
          setRecordingState('error');
          setAudioError('playbackError');
        }
      });
    } catch {
      if (mountedRef.current) {
        setRecordingState('error');
        setAudioError('playbackError');
      }
    }
  }, [audioPlayer, mountedRef, pausePlayback, setRecordingState]);

  useEffect(() => {
    if (!recorderState.isRecording) return;
    const timer = setTimeout(() => { void stopRecording(); }, Math.max(0, 120000 - recorderState.durationMillis));
    return () => clearTimeout(timer);
  }, [recorderState.isRecording, recorderState.durationMillis, stopRecording]);

  const voiceState: VoiceAssistantState = speechStatus === 'speaking' ? 'speaking' : recordingState;
  return {
    audioRecorder, audioPlayer, recorderState, playerStatus, recordingUri, recordingBusy, recordingBusyRef,
    micPermission, voiceState, audioError, hasActiveAudio, needsRecordingCleanup, reserveRecording,
    hasPrivateRecording: () => privateOwner.current !== null,
    startRecording, stopRecording, cancelRecording, togglePlayback, pausePlayback, stopPlayback, requestMicPermission,
  };
}
