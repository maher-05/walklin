import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import colors from '../constants/colors';
import { useEffect, useState } from 'react';
import { speak, stopSpeaking, subscribeSpeech, type SpeechStatus } from '../services/speechService';
import type { SpeechSpeed } from '../services/speechService';
import type { Language } from '../types/assistant';
type SettingsScreenProps = {
  onBack: () => void;
  title: string;
  description: string;
  backLabel: string;
  languageLabel: string;
  selectedLanguage: Language;
  onLanguageChange: (language: Language) => void;
  voiceFeedbackEnabled: boolean;
  onVoiceFeedbackChange: (enabled: boolean) => void;
  speechSpeed: SpeechSpeed;
  onSpeechSpeedChange: (speed: SpeechSpeed) => void;
};

const SPEED_OPTIONS: { value: SpeechSpeed; rate: string; english: string; french: string }[] = [
  { value: 'slow', rate: '0.7×', english: 'Slow', french: 'Lente' },
  { value: 'normal', rate: '0.9×', english: 'Normal', french: 'Normale' },
  { value: 'fast', rate: '1.2×', english: 'Fast', french: 'Rapide' },
];

export default function SettingsScreen({
  onBack,
  title,
  description,
  backLabel,
  languageLabel,
  selectedLanguage,
  onLanguageChange,
  voiceFeedbackEnabled,
  onVoiceFeedbackChange,
  speechSpeed,
  onSpeechSpeedChange,
}: SettingsScreenProps) {
  const isFrench = selectedLanguage === 'French';
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  useEffect(() => {
    const unsubscribe = subscribeSpeech(setSpeechStatus);
    return () => { unsubscribe(); void stopSpeaking(); };
  }, []);

  const testVoice = () => {
    void speak(
      isFrench
        ? 'Bonjour ! Voici un exemple de la voix de Walklin à la vitesse sélectionnée.'
        : 'Hello! This is a sample of the Walklin voice at your selected speed.',
      isFrench ? 'french' : 'english'
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>

      <Text style={styles.sectionTitle}>{languageLabel}</Text>
      <View style={styles.languageOptions}>
        <Pressable
          style={[styles.languageButton, selectedLanguage === 'English' && styles.selectedButton]}
          onPress={() => onLanguageChange('English')}
          accessibilityRole="button"
          accessibilityState={{ selected: selectedLanguage === 'English' }}
          accessibilityLabel={isFrench ? 'Anglais' : 'English'}
          accessibilityHint={isFrench ? 'Choisir l’anglais' : 'Select English language'}
        >
          <Text style={styles.languageText}>English</Text>
        </Pressable>
        <Pressable
          style={[styles.languageButton, selectedLanguage === 'French' && styles.selectedButton]}
          onPress={() => onLanguageChange('French')}
          accessibilityRole="button"
          accessibilityState={{ selected: selectedLanguage === 'French' }}
          accessibilityLabel={isFrench ? 'Français' : 'French'}
          accessibilityHint={isFrench ? 'Choisir le français' : 'Select French language'}
        >
          <Text style={styles.languageText}>Français</Text>
        </Pressable>
      </View>

      <View style={styles.voiceSection}>
        <View style={styles.voiceText}>
          <Text style={styles.sectionTitle}>
            {isFrench ? 'Retour vocal' : 'Voice Feedback'}
          </Text>
          <Text style={styles.voiceDescription}>
            {isFrench
              ? 'Lire les annonces de l’assistant à voix haute. La lecture des enregistrements reste disponible.'
              : 'Speak assistant announcements aloud. Recorded audio playback stays available.'}
          </Text>
        </View>
        <Switch
          value={voiceFeedbackEnabled}
          onValueChange={onVoiceFeedbackChange}
          trackColor={{ false: colors.border, true: colors.primary }}
          thumbColor={colors.text}
          accessibilityLabel={isFrench ? 'Retour vocal' : 'Voice Feedback'}
          accessibilityRole="switch"
          accessibilityState={{ checked: voiceFeedbackEnabled }}
          accessibilityHint={isFrench
            ? 'Active ou désactive les annonces parlées, sans affecter les enregistrements'
            : 'Turns spoken announcements on or off without affecting recorded audio'}
        />
      </View>

      <View style={styles.speedSection}>
        <Text style={styles.sectionTitle}>
          {isFrench ? 'Vitesse de la voix' : 'Speech Speed'}
        </Text>
        <Text style={styles.voiceDescription}>
          {isFrench
            ? 'Choisissez la vitesse des annonces parlées.'
            : 'Choose how quickly Walklin speaks announcements.'}
        </Text>
        <View style={styles.speedOptions}>
          {SPEED_OPTIONS.map((option) => {
            const selected = speechSpeed === option.value;
            const label = isFrench ? option.french : option.english;
            return (
              <Pressable
                key={option.value}
                style={[styles.speedButton, selected && styles.selectedButton]}
                onPress={() => onSpeechSpeedChange(option.value)}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={`${label}, ${option.rate}`}
                accessibilityHint={isFrench ? 'Choisir cette vitesse de lecture' : 'Choose this speech speed'}
              >
                <Text style={styles.speedLabel}>{label}</Text>
                <Text style={styles.speedRate}>{option.rate}</Text>
              </Pressable>
            );
          })}
        </View>
        {(speechStatus === 'error' || speechStatus === 'unavailable') && <Text style={styles.voiceDescription} accessibilityLiveRegion="polite">
          {isFrench ? 'Voix indisponible. Installez une voix dans les paramètres de synthèse vocale Android.' : 'Voice unavailable. Install a voice in Android text-to-speech settings.'}
        </Text>}
        <Pressable
          style={styles.testButton}
          onPress={() => {
            void testVoice();
          }}
          accessibilityRole="button"
          accessibilityLabel={isFrench ? 'Tester la voix' : 'Test Voice'}
          accessibilityHint={isFrench
            ? 'Lire un exemple avec la vitesse sélectionnée, même si le retour vocal est désactivé'
            : 'Play a sample at the selected speed, even if voice feedback is off'}
        >
          <Text style={styles.testButtonText}>
            {isFrench ? 'Tester la voix' : 'Test Voice'}
          </Text>
        </Pressable>
      </View>

      <Pressable
        style={styles.backButton}
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel={backLabel}
        accessibilityHint={isFrench ? 'Retourner au tableau de bord' : 'Return to dashboard'}
      >
        <Text style={styles.backButtonText}>{backLabel}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, width: '100%', maxWidth: 720, alignSelf: 'center', padding: 24, paddingTop: 48, paddingBottom: 48 },
  title: { color: colors.text, fontSize: 28, fontWeight: 'bold', marginBottom: 10 },
  description: { color: colors.muted, fontSize: 15, marginBottom: 40 },
  sectionTitle: { color: colors.text, fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  languageOptions: { gap: 12 },
  languageButton: { minHeight: 52, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 16 },
  selectedButton: { borderColor: colors.primary, borderWidth: 2 },
  languageText: { color: colors.text, fontSize: 16 },
  voiceSection: { flexDirection: 'row', alignItems: 'center', gap: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 16, marginTop: 30 },
  voiceText: { flex: 1 },
  voiceDescription: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  speedSection: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 16, marginTop: 18 },
  speedOptions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  speedButton: { flex: 1, minHeight: 64, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  speedLabel: { color: colors.text, fontSize: 14, fontWeight: 'bold' },
  speedRate: { color: colors.muted, fontSize: 12, marginTop: 4 },
  testButton: { minHeight: 52, backgroundColor: colors.border, borderRadius: 12, padding: 14, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  testButtonText: { color: colors.text, fontSize: 16, fontWeight: 'bold' },
  backButton: { minHeight: 52, backgroundColor: colors.primary, padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 32 },
  backButtonText: { color: colors.background, fontSize: 16, fontWeight: 'bold' },
});
