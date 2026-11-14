import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AudioModule, useAudioRecorder, useAudioRecorderState, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { stopSpeaking, type SpeechStatus } from '../services/speechService';
import type { Language, VoiceAssistantState } from '../types/assistant';
type Runtime = { mountedRef: { current: boolean }; operationRef: { current: boolean }; generationRef: { current: number } };
type AudioError = 'permissionDenied' | 'permissionError' | 'recordingStartError' | 'recordingStopError' | 'recordingMissing' | 'playbackError' | 'audioModeError';
type RecordingState = Exclude<VoiceAssistantState, 'speaking'>;

export function useLocalAudio({ mountedRef, operationRef, generationRef }: Runtime, selectedLanguage: Language, speechStatus: SpeechStatus = 'idle') {
  const [recordingBusy, setRecordingBusy] = useState(false);
  const recordingBusyRef = useRef(false);
  const recordingAttemptRef = useRef(0);
  const [recordingState, setRecordingStateValue] = useState<RecordingState>('idle');
  const recordingStateRef = useRef<RecordingState>('idle');
  const setRecordingState = useCallback((value: RecordingState) => {
    recordingStateRef.current = value;
    setRecordingStateValue(value);
  }, []);
  const [audioError, setAudioError] = useState<AudioError | null>(null);
  const [micPermission, setMicPermission] = useState<boolean | null>(null);
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(audioRecorder);
  const [recordingUri, setRecordingUri] = useState<string | null>(null);
  const audioPlayer = useAudioPlayer(null);
  const playerStatus = useAudioPlayerStatus(audioPlayer);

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
      return true;
    } catch {
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('audioModeError');
      }
      return false;
    }
  }, [mountedRef, setRecordingState]);

  const requestMicPermission = useCallback(async () => {
    if (recordingBusyRef.current || operationRef.current) return false;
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

  const startRecording = useCallback(async () => {
    if (recordingBusyRef.current || operationRef.current || audioRecorder.isRecording) return;
    const attempt = ++recordingAttemptRef.current;
    const generation = generationRef.current;
    const current = () => mountedRef.current && recordingAttemptRef.current === attempt && generationRef.current === generation;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    setRecordingState('requestingPermission');
    setAudioError(null);
    try {
      if (!micPermission) {
        const status = await AudioModule.requestRecordingPermissionsAsync();
        if (!current()) return;
        setMicPermission(status.granted);
        if (!status.granted) {
          setRecordingState('error');
          setAudioError('permissionDenied');
          return;
        }
      }
      if (!current()) return;
      await stopSpeaking();
      audioPlayer.pause();
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await audioRecorder.prepareToRecordAsync();
      if (!current()) {
        if (audioRecorder.isRecording) await audioRecorder.stop();
        await setMode(attempt);
        return;
      }
      audioRecorder.record();
      if (current()) setRecordingState('listening');
    } catch {
      if (current()) {
        setRecordingState('error');
        setAudioError('recordingStartError');
      }
      if (audioRecorder.isRecording) {
        try { await audioRecorder.stop(); } catch {
          if (mountedRef.current && recordingAttemptRef.current === attempt) {
            setRecordingState('error');
            setAudioError('recordingStopError');
          }
        }
      }
      await setMode(attempt);
    } finally {
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [audioPlayer, audioRecorder, generationRef, micPermission, mountedRef, operationRef, setMode, setRecordingState]);

  const stopRecording = useCallback(async () => {
    if (recordingBusyRef.current || !audioRecorder.isRecording) return;
    const attempt = recordingAttemptRef.current;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    setRecordingState('processing');
    setAudioError(null);
    try {
      await audioRecorder.stop();
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        const uri = audioRecorder.uri;
        setRecordingUri(uri ?? null);
        if (uri) {
          audioPlayer.replace(uri);
          setRecordingState('completed');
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
      await setMode(attempt);
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [audioPlayer, audioRecorder, mountedRef, setMode, setRecordingState]);

  const cancelRecording = useCallback(async () => {
    const active = audioRecorder.isRecording || recordingStateRef.current === 'requestingPermission' || recordingStateRef.current === 'listening' || recordingStateRef.current === 'processing';
    if (!active) return;
    const attempt = ++recordingAttemptRef.current;
    if (mountedRef.current) {
      setRecordingState('cancelled');
      setAudioError(null);
      setRecordingUri(null);
    }
    const wasBusy = recordingBusyRef.current;
    const ownsLock = !wasBusy;
    if (ownsLock) {
      recordingBusyRef.current = true;
      if (mountedRef.current) setRecordingBusy(true);
    }
    try {
      if (audioRecorder.isRecording && !wasBusy) await audioRecorder.stop();
    } catch {
      if (mountedRef.current && recordingAttemptRef.current === attempt) {
        setRecordingState('error');
        setAudioError('recordingStopError');
      }
    } finally {
      await setMode(attempt);
      if (ownsLock) {
        recordingBusyRef.current = false;
        if (mountedRef.current) setRecordingBusy(false);
      }
    }
  }, [audioRecorder, mountedRef, setMode, setRecordingState]);

  const togglePlayback = useCallback(async () => {
    try {
      if (audioRecorder.isRecording || recordingBusyRef.current || operationRef.current) return;
      if (!recordingUri) return;
      if (playerStatus.playing) {
        audioPlayer.pause();
      } else {
        await stopSpeaking();
        if (mountedRef.current && !audioRecorder.isRecording && !recordingBusyRef.current && !operationRef.current) audioPlayer.play();
      }
    } catch {
      if (mountedRef.current) {
        setRecordingState('error');
        setAudioError('playbackError');
      }
    }
  }, [audioPlayer, audioRecorder, mountedRef, operationRef, playerStatus.playing, recordingUri, setRecordingState]);

  const stopPlayback = useCallback(() => {
    try {
      audioPlayer.pause();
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
  }, [audioPlayer, mountedRef, setRecordingState]);

  useEffect(() => {
    if (!recorderState.isRecording) return;
    const timer = setTimeout(() => { void stopRecording(); }, Math.max(0, 120000 - recorderState.durationMillis));
    return () => clearTimeout(timer);
  }, [recorderState.isRecording, recorderState.durationMillis, stopRecording]);

  const voiceState: VoiceAssistantState = speechStatus === 'speaking' ? 'speaking' : recordingState;
  return {
    audioRecorder, audioPlayer, recorderState, playerStatus, recordingUri, recordingBusy, recordingBusyRef,
    micPermission, voiceState, audioError, startRecording, stopRecording, cancelRecording, togglePlayback, stopPlayback, requestMicPermission,
  };
}
