
import { Pressable, StyleSheet, Text, View } from 'react-native';

import colors from '../constants/colors';
import type { Language } from '../types/assistant';

// Props received from AppNavigator
type SettingsScreenProps = {
  onBack: () => void;
  title: string;
  description: string;
  backLabel: string;
  languageLabel: string;
  selectedLanguage: Language;
  onLanguageChange: (language: Language) => void;
};

// Settings screen component
export default function SettingsScreen({
  onBack,
  title,
  description,
  backLabel,
  languageLabel,
  selectedLanguage,
  onLanguageChange,
}: SettingsScreenProps) {
  return (
    <View style={styles.container}>
      {/* Settings heading */}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>

      {/* Language selection */}
      <Text style={styles.sectionTitle}>{languageLabel}</Text>

      <View style={styles.languageOptions}>
        <Pressable
          style={[
            styles.languageButton,
            selectedLanguage === 'English' && styles.selectedButton,
          ]}
          onPress={() => onLanguageChange('English')}
        >
          <Text style={styles.languageText}>English</Text>
        </Pressable>

        <Pressable
          style={[
            styles.languageButton,
            selectedLanguage === 'French' && styles.selectedButton,
          ]}
          onPress={() => onLanguageChange('French')}
        >
          <Text style={styles.languageText}>Français</Text>
        </Pressable>
      </View>

      {/* Return to dashboard */}
      <Pressable style={styles.backButton} onPress={onBack}>
        <Text style={styles.backButtonText}>{backLabel}</Text>
      </Pressable>
    </View>
  );
}

// Settings screen styles
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    padding: 24,
    justifyContent: 'center',
  },
  title: {
    color: colors.text,
    fontSize: 28,
    fontWeight: 'bold',
    marginBottom: 10,
  },
  description: {
    color: colors.muted,
    fontSize: 15,
    marginBottom: 40,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  languageOptions: {
    gap: 12,
  },
  languageButton: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 16,
  },
  selectedButton: {
    borderColor: colors.primary,
    borderWidth: 2,
  },
  languageText: {
    color: colors.text,
    fontSize: 16,
  },
  backButton: {
    backgroundColor: colors.primary,
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 32,
  },
  backButtonText: {
    color: colors.background,
    fontSize: 16,
    fontWeight: 'bold',
  },
});
