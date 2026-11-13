import { useEffect, useState } from 'react';
import { View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import DashboardScreen from '../screens/DashboardScreen';
import SettingsScreen from '../screens/SettingsScreen';
import translations from '../constants/translations';
import { setSpeechSpeed, stopSpeaking } from '../services/speechService';
import type { SpeechSpeed } from '../services/speechService';
import type { AppScreen, Language } from '../types/assistant';

const VOICE_FEEDBACK_KEY = '@walklin/voiceFeedbackEnabled';
const SPEECH_SPEED_KEY = '@walklin/speechSpeed';

function isSpeechSpeed(value: string | null): value is SpeechSpeed {
  return value === 'slow' || value === 'normal' || value === 'fast';
}

export default function AppNavigator() {
  const [currentScreen, setCurrentScreen] = useState<AppScreen>('dashboard');
  const [selectedLanguage, setSelectedLanguage] = useState<Language>('English');
  const [voiceFeedbackEnabled, setVoiceFeedbackEnabled] = useState(true);
  const [speechSpeed, setSpeechSpeedState] = useState<SpeechSpeed>('normal');
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function loadPreferences() {
      try {
        const [storedFeedback, storedSpeed] = await Promise.all([
          AsyncStorage.getItem(VOICE_FEEDBACK_KEY),
          AsyncStorage.getItem(SPEECH_SPEED_KEY),
        ]);

        if (!mounted) return;
        if (storedFeedback !== null) {
          setVoiceFeedbackEnabled(storedFeedback === 'true');
        }
        if (isSpeechSpeed(storedSpeed)) {
          setSpeechSpeedState(storedSpeed);
          setSpeechSpeed(storedSpeed);
        }
      } catch (error) {
        console.error('Could not load voice preferences:', error);
      } finally {
        if (mounted) setPreferencesLoaded(true);
      }
    }

    void loadPreferences();
    return () => { mounted = false; };
  }, []);

  const handleVoiceFeedbackChange = (enabled: boolean) => {
    setVoiceFeedbackEnabled(enabled);
    if (!enabled) void stopSpeaking();
    void AsyncStorage.setItem(VOICE_FEEDBACK_KEY, String(enabled)).catch((error) => {
      console.error('Could not save voice preference:', error);
    });
  };

  const handleSpeechSpeedChange = (speed: SpeechSpeed) => {
    setSpeechSpeedState(speed);
    setSpeechSpeed(speed);
    void stopSpeaking();
    void AsyncStorage.setItem(SPEECH_SPEED_KEY, speed).catch((error) => {
      console.error('Could not save speech speed:', error);
    });
  };

  const t = translations[selectedLanguage];
  if (!preferencesLoaded) return null;

  return <View style={{ flex: 1 }}>
    {currentScreen === 'settings' && (
      <SettingsScreen
        onBack={() => setCurrentScreen('dashboard')}
        title={t.settings}
        description={t.description}
        backLabel={t.backToDashboard}
        languageLabel={t.language}
        selectedLanguage={selectedLanguage}
        onLanguageChange={setSelectedLanguage}
        voiceFeedbackEnabled={voiceFeedbackEnabled}
        onVoiceFeedbackChange={handleVoiceFeedbackChange}
        speechSpeed={speechSpeed}
        onSpeechSpeedChange={handleSpeechSpeedChange}
      />
    )}
    <View style={{ flex: 1, display: currentScreen === 'dashboard' ? 'flex' : 'none' }}>
      <DashboardScreen
        selectedLanguage={selectedLanguage}
        voiceFeedbackEnabled={voiceFeedbackEnabled}
        onOpenSettings={() => setCurrentScreen('settings')}
      />
    </View>
  </View>;
}
