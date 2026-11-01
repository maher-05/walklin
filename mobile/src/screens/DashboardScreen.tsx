
// React hooks for state, effects, and animation references
import { useEffect, useRef, useState } from 'react';

// React Native components
import {
  Alert,
  Animated,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

// Reusable components
import ActionCard from '../components/ActionCard';
import StatusCard from '../components/StatusCard';

// Shared constants and types
import colors from '../constants/colors';
import translations from '../constants/translations';
import type { AssistantState, Language } from '../types/assistant';

// Props received from AppNavigator
type DashboardScreenProps = {
  selectedLanguage: Language;
  onOpenSettings: () => void;
};

// Main dashboard component
export default function DashboardScreen({
  selectedLanguage,
  onOpenSettings,
}: DashboardScreenProps) {

  // Current assistant state
  const [state, setState] = useState<AssistantState>('inactive');

  // Get translations for the selected language
  const t = translations[selectedLanguage];

  // Temporary device states (hardware integration comes later)
  const cameraOn = false;
  const micOn = false;

  // Check the assistant's current status
  const isActive = state === 'active';
  const isStarting = state === 'starting';
  const isOn = isActive || isStarting;

  // Information displayed for each assistant state
  const assistantInfo = {
    inactive: {
      symbol: '○',
      label: t.inactive,
      message: t.ready,
    },
    starting: {
      symbol: '◌',
      label: t.starting,
      message: t.preparing,
    },
    active: {
      symbol: '●',
      label: t.active,
      message: t.helping,
    },
    stopped: {
      symbol: '○',
      label: t.stopped,
      message: t.stoppedMessage,
    },
  }[state];

  // Simulate assistant startup
  useEffect(() => {
    if (state !== 'starting') return;

    const timer = setTimeout(() => {
      setState('active');
    }, 1500);

    return () => clearTimeout(timer);
  }, [state]);

  // Reference used to animate the assistant orb
  const pulse = useRef(new Animated.Value(1)).current;

  // Animate the orb while the assistant is active or starting
  useEffect(() => {
    if (!isOn) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.15,
          duration: 1200,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1200,
          useNativeDriver: true,
        }),
      ])
    );

    animation.start();

    return () => animation.stop();
  }, [isOn, pulse]);

  // Start or stop the assistant
  function handleMainPress() {
    setState(isActive ? 'stopped' : 'starting');
  }

  // Show a message for features not implemented yet
  function showComingSoon(feature: string) {
    Alert.alert(t.comingSoon, `${feature} ${t.futureMessage}`);
  }

  // Dashboard layout
  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >

        {/* App header and connection status */}
        <View style={styles.header}>
          <View style={styles.logoContainer}>
            <View style={styles.logo}>
              <Text style={styles.logoLetter}>W</Text>
            </View>

            <Text style={styles.logoName}>Walklin</Text>
          </View>

          <View style={styles.connectionBadge}>
            <View style={styles.connectionDot} />
            <Text style={styles.connectionText}>Not connected</Text>
          </View>
        </View>

        {/* Welcome message */}
        <View style={styles.welcomeSection}>
          <Text style={styles.welcomeTitle}>{t.welcome}</Text>
          <Text style={styles.welcomeDescription}>{t.description}</Text>
        </View>

        {/* Animated assistant orb and status */}
        <View style={styles.orbSection}>
          <Animated.View
            style={[
              styles.orb,
              {
                backgroundColor: isOn ? colors.primary : colors.dim,
                transform: [{ scale: pulse }],
              },
            ]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text style={styles.orbSymbol}>
              {assistantInfo.symbol}
            </Text>
          </Animated.View>

          <Text style={styles.assistantStatus}>
            {assistantInfo.label}
          </Text>

          <Text
            style={styles.assistantMessage}
            accessibilityLiveRegion="polite"
          >
            {assistantInfo.message}
          </Text>
        </View>

        {/* Main assistant control button */}
        <Pressable
          style={({ pressed }) => [
            styles.mainButton,
            isActive && styles.stopButton,
            isStarting && styles.startingButton,
            pressed && !isStarting && styles.pressed,
          ]}
          onPress={handleMainPress}
          disabled={isStarting}
          accessibilityRole="button"
          accessibilityLabel={
            isActive ? 'Stop assistant' : 'Start assistant'
          }
        >
          <Text
            style={[
              styles.mainButtonText,
              isActive && styles.stopButtonText,
              isStarting && styles.startingButtonText,
            ]}
          >
            {isActive ? t.stop : isStarting ? t.starting : t.start}
          </Text>
        </Pressable>

        {/* Camera and microphone status */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.deviceStatus}</Text>

          <View style={styles.statusCards}>
            <StatusCard
              title={t.camera}
              isOn={cameraOn}
              onLabel={t.on}
              offLabel={t.off}
              connectedLabel={t.connected}
              notConnectedLabel={t.notConnected}
            />

            <StatusCard
              title={t.microphone}
              isOn={micOn}
              onLabel={t.on}
              offLabel={t.off}
              connectedLabel={t.connected}
              notConnectedLabel={t.notConnected}
            />
          </View>
        </View>

        {/* Dashboard quick actions */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.quickActions}</Text>

          <View style={styles.actionCards}>
            <ActionCard
              title={t.askQuestion}
              subtitle={t.talk}
              onPress={() => showComingSoon(t.askQuestion)}
            />

            <ActionCard
              title={t.settings}
              subtitle={t.description}
              onPress={onOpenSettings}
            />
          </View>
        </View>

        {/* App footer */}
        <Text style={styles.footer}>{t.footer}</Text>
      </ScrollView>
    </View>
  );
}

// Dashboard styles
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 32,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 40,
  },
  logoContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logo: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  logoLetter: {
    color: colors.background,
    fontSize: 22,
    fontWeight: 'bold',
  },
  logoName: {
    color: colors.text,
    fontSize: 22,
    fontWeight: 'bold',
  },
  connectionBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 20,
  },
  connectionDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.dim,
  },
  connectionText: {
    color: colors.muted,
    fontSize: 11,
  },
  welcomeSection: {
    marginBottom: 30,
  },
  welcomeTitle: {
    color: colors.text,
    fontSize: 30,
    fontWeight: 'bold',
    marginBottom: 10,
  },
  welcomeDescription: {
    color: colors.muted,
    fontSize: 16,
    lineHeight: 24,
  },
  orbSection: {
    alignItems: 'center',
    marginBottom: 28,
  },
  orb: {
    width: 130,
    height: 130,
    borderRadius: 65,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  orbSymbol: {
    color: colors.background,
    fontSize: 55,
    fontWeight: 'bold',
  },
  assistantStatus: {
    color: colors.text,
    fontSize: 22,
    fontWeight: 'bold',
    marginBottom: 6,
  },
  assistantMessage: {
    color: colors.muted,
    fontSize: 14,
    textAlign: 'center',
  },
  mainButton: {
    height: 72,
    borderRadius: 40,
    backgroundColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 36,
  },
  mainButtonText: {
    color: colors.background,
    fontSize: 17,
    fontWeight: 'bold',
  },
  stopButton: {
    backgroundColor: colors.danger,
  },
  stopButtonText: {
    color: colors.text,
  },
  startingButton: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  startingButtonText: {
    color: colors.primary,
  },
  pressed: {
    opacity: 0.75,
  },
  section: {
    marginBottom: 30,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 14,
  },
  statusCards: {
    flexDirection: 'row',
    gap: 12,
  },
  actionCards: {
    gap: 12,
  },
  footer: {
    color: colors.dim,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
  },
});
