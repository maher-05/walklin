
// Possible states of the Walklin assistant
export type AssistantState =
  | 'inactive'
  | 'starting'
  | 'active'
  | 'stopped'
  | 'stopping'
  | 'error';

// Languages currently supported by the app
export type Language = 'English' | 'French';

export type VoiceAssistantState =
  | 'idle'
  | 'requestingPermission'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'completed'
  | 'error'
  | 'cancelled';

// Screens available in the app
export type AppScreen = 'dashboard' | 'settings';
