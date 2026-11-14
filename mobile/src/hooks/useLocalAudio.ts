import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { AudioModule, useAudioRecorder, useAudioRecorderState, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { stopSpeaking } from '../services/speechService';
import copy from '../constants/copy';
import type { Language } from '../types/assistant';
type Runtime = { mountedRef: { current: boolean }; operationRef: { current: boolean }; generationRef: { current: number } };
export function useLocalAudio({ mountedRef, operationRef, generationRef }: Runtime, selectedLanguage: Language) {
  const isFrench = selectedLanguage === 'French';
  const [recordingBusy, setRecordingBusy] = useState(false);
  const recordingBusyRef = useRef(false);
  // Check and request microphone permission
  // Store the microphone permission status
  const [micPermission, setMicPermission] = useState<boolean | null>(null);

  // Create and monitor the audio recorder
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(audioRecorder);

  // Store the latest recording's file location
  const [recordingUri, setRecordingUri] = useState<string | null>(null);

  // Create and monitor the audio player
  const audioPlayer = useAudioPlayer(null);
  const playerStatus = useAudioPlayerStatus(audioPlayer);

  // Refresh OS permissions without asking again when the app returns.
  useEffect(() => {
    let alive = true;
    const checkMicrophonePermission = async () => {
      const status = await AudioModule.getRecordingPermissionsAsync();
      if (alive && mountedRef.current) setMicPermission(status.granted);
    };

    const refresh = () => { void checkMicrophonePermission().catch(() => { if (alive && mountedRef.current) setMicPermission(false); }); };
    refresh();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') refresh(); });
    return () => { alive = false; subscription.remove(); };
  }, [mountedRef]);

  // Request microphone permission when needed
  const requestMicPermission = async () => {
    const status = await AudioModule.requestRecordingPermissionsAsync();
    if (mountedRef.current) setMicPermission(status.granted);
    return status.granted;
  };

  // Start recording audio
  const startRecording = async () => {
    if (recordingBusyRef.current || operationRef.current || audioRecorder.isRecording) return;
    const generation = generationRef.current;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    try {
      if (!micPermission && !await requestMicPermission()) {
        Alert.alert(isFrench ? 'Microphone refusé' : 'Microphone denied', isFrench ? 'Autorisez le microphone dans les paramètres Android.' : 'Allow microphone access in Android settings.');
        return;
      }
      if (!mountedRef.current) return;
      await stopSpeaking();
      audioPlayer.pause();

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await audioRecorder.prepareToRecordAsync();
      if (mountedRef.current && generationRef.current === generation) {
        audioRecorder.record();
      } else {
        await audioRecorder.stop().catch(() => {});
        await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      }
    } catch {
      if (mountedRef.current) Alert.alert(isFrench ? 'Erreur audio' : 'Recording error', isFrench ? 'Enregistrement impossible.' : 'Could not start recording.');
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    } finally {
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  };

  // Stop recording audio
  const stopRecording = useCallback(async () => {
    if (recordingBusyRef.current) return;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    try {
      await audioRecorder.stop();

      const uri = audioRecorder.uri;
      if (!mountedRef.current) return;
      setRecordingUri(uri ?? null);

      if (uri) {
        audioPlayer.replace(uri);
      }

      Alert.alert(
        isFrench ? 'Enregistrement local' : 'Local recording saved',
        uri ? (isFrench ? 'Prêt à écouter. Aucun audio envoyé au serveur.' : 'Ready to play. No audio was sent to the server.') : (isFrench ? 'Fichier indisponible.' : 'Recording location unavailable.')
      );
    } catch {
      if (mountedRef.current) Alert.alert(isFrench ? 'Erreur audio' : 'Recording error', isFrench ? 'Arrêt impossible.' : 'Could not stop recording.');
    } finally {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  }, [audioRecorder, audioPlayer, isFrench, mountedRef]);

  // Play or pause the saved recording
  const togglePlayback = async () => {
    try {
    if (audioRecorder.isRecording || recordingBusyRef.current || operationRef.current) return;
    if (!recordingUri) {
      Alert.alert(copy[selectedLanguage].recording, copy[selectedLanguage].recordFirst);
      return;
    }

    if (playerStatus.playing) {
      audioPlayer.pause();
    } else {
      await stopSpeaking();
      if (mountedRef.current && !audioRecorder.isRecording && !recordingBusyRef.current && !operationRef.current) audioPlayer.play();
    }
    } catch { if (mountedRef.current) Alert.alert(isFrench ? 'Erreur audio' : 'Playback error'); }
  };

  const stopPlayback = () => { try { audioPlayer.pause(); void audioPlayer.seekTo(0).catch(() => {}); } catch { Alert.alert(isFrench ? 'Erreur audio' : 'Playback error'); } };

  // Bound local recordings even when the user leaves the tools modal open.
  useEffect(() => {
    if (!recorderState.isRecording) return;
    const timer = setTimeout(() => { void stopRecording(); }, Math.max(0, 120000 - recorderState.durationMillis));
    return () => clearTimeout(timer);
  }, [recorderState.isRecording, recorderState.durationMillis, stopRecording]);

  return { audioRecorder, audioPlayer, recorderState, playerStatus, recordingUri, recordingBusy, recordingBusyRef,
    micPermission, startRecording, stopRecording, togglePlayback, stopPlayback, requestMicPermission };
}
