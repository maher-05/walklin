import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useAssistantSession } from '../hooks/useAssistantSession';
import { usePreferences } from '../hooks/usePreferences';
import { useQuestions } from '../hooks/useQuestions';
import { useBackendHealth } from '../hooks/useBackendHealth';
import { useDashboardRequests } from '../hooks/useDashboardRequests';
import { useDashboardVoice } from '../hooks/useDashboardVoice';
import { useProactiveAlerts } from '../hooks/useProactiveAlerts';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { backendConnection } from '../services/apiConfig';
import { clearSpeechReplay } from '../services/speechService';

function useAppState() {
  const connection = useSyncExternalStore(backendConnection.subscribe, backendConnection.getSnapshot);
  useEffect(() => { void backendConnection.initialize(AsyncStorage); }, []);

  const preferences = usePreferences();
  const assistant = useAssistantSession(preferences.language, preferences.voiceFeedbackEnabled, backendConnection);
  const questions = useQuestions(preferences.language, preferences.voiceFeedbackEnabled && !assistant.audio.recorderState.isRecording && !assistant.audio.recordingBusy && !assistant.audio.playerStatus.playing);
  const health = useBackendHealth(connection.ready, connection.url);
  const { enroll, pairedDevice, signedOut, automaticEnrollmentPaused } = assistant;
  useEffect(() => {
    if (connection.ready && connection.url && !connection.switching && health.status === 'online' &&
        !pairedDevice && !signedOut && !automaticEnrollmentPaused) void enroll();
  }, [connection.ready, connection.url, connection.switching, health.status, pairedDevice, signedOut, automaticEnrollmentPaused, enroll]);
  const dashboardRequests = useDashboardRequests(connection.switching ? undefined : pairedDevice?.access_token,
    preferences.language, preferences.loaded && preferences.voiceFeedbackEnabled,
    preferences.loaded && preferences.wakeEnabled, assistant.audio.hasActiveAudio,
    assistant.invalidateAuthentication);
  const dashboardVoice = useDashboardVoice(connection.switching ? undefined : pairedDevice?.access_token, dashboardRequests.requests,
    preferences.language === 'French', preferences.loaded && preferences.voiceFeedbackEnabled,
    preferences.loaded && preferences.wakeEnabled, assistant.audio,
    dashboardRequests.finishVoiceDecision, assistant.invalidateAuthentication);
  const proactiveAlerts = useProactiveAlerts(assistant.activeSession, connection.switching ? undefined : pairedDevice?.access_token,
    preferences.language, preferences.loaded && preferences.proactiveWarnings && preferences.voiceFeedbackEnabled,
    assistant.audio.hasActiveAudio);
  const saveBackend = (value: string) => backendConnection.save(value, AsyncStorage, assistant.canSwitchBackend, () => {
    clearSpeechReplay();
    assistant.resetBackendState();
  });
  return { preferences, assistant, questions, dashboardRequests, dashboardVoice, proactiveAlerts, health, connection, saveBackend };
}
type AppState = ReturnType<typeof useAppState>;
const Context = createContext<AppState | null>(null);
export function AssistantProvider({ children }: { children: ReactNode }) {
  const state = useAppState();
  return <Context.Provider value={state}>{children}</Context.Provider>;
}
export function useWalklin() {
  const value = useContext(Context);
  if (!value) throw new Error('Walklin screens require AssistantProvider.');
  return value;
}
