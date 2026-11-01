
import { useState } from 'react';

import DashboardScreen from '../screens/DashboardScreen';
import SettingsScreen from '../screens/SettingsScreen';

import translations from '../constants/translations';
import type { AppScreen, Language } from '../types/assistant';

// Controls navigation and shared language settings
export default function AppNavigator() {

  // Track the current screen
  const [currentScreen, setCurrentScreen] =
    useState<AppScreen>('dashboard');

  // Track the selected language
  const [selectedLanguage, setSelectedLanguage] =
    useState<Language>('English');

  // Get translations for the selected language
  const t = translations[selectedLanguage];

  // Display Settings when selected
  if (currentScreen === 'settings') {
    return (
      <SettingsScreen
        onBack={() => setCurrentScreen('dashboard')}
        title={t.settings}
        description={t.description}
        backLabel={t.backToDashboard}
        languageLabel={t.language}
        selectedLanguage={selectedLanguage}
        onLanguageChange={setSelectedLanguage}
      />
    );
  }

  // Display Dashboard by default
  return (
    <DashboardScreen
      selectedLanguage={selectedLanguage}
      onOpenSettings={() => setCurrentScreen('settings')}
    />
  );
}
