import { createContext, useContext, type ReactNode } from 'react';
import { useAssistantSession } from '../hooks/useAssistantSession';
import { usePreferences } from '../hooks/usePreferences';
import { useQuestions } from '../hooks/useQuestions';
import { useBackendHealth } from '../hooks/useBackendHealth';

function useAppState() {
  const preferences = usePreferences();
  const assistant = useAssistantSession(preferences.language, preferences.voiceFeedbackEnabled);
  const questions = useQuestions(preferences.language, preferences.voiceFeedbackEnabled && !assistant.audio.recorderState.isRecording && !assistant.audio.recordingBusy && !assistant.audio.playerStatus.playing);
  const health = useBackendHealth();
  return { preferences, assistant, questions, health };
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
