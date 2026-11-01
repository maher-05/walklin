
import { useEffect, useRef, useState } from 'react';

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

// 1. COLORS
const colors = {
  background: '#0B1220',
  card: '#151F30',
  border: '#263349',
  primary: '#36D6C5',
  secondary: '#638CFF',
  text: '#FFFFFF',
  muted: '#9FB0C8',
  dim: '#4A5A75',
  danger: '#FF6B6B',
};

// 2. ASSISTANT STATES
type AssistantState = 'inactive' | 'starting' | 'active' | 'stopped';
const translations = {
  English: {
    welcome: "Hello, I'm Walklin.",
    description: 'Your personal visual assistant, ready to help you understand the world around you.',
    inactive: 'Inactive',
    starting: 'Starting...',
    active: 'Active',
    stopped: 'Stopped',
    ready: 'Your assistant is ready when you are.',
    preparing: 'Preparing your assistant.',
    helping: 'Your assistant is ready to help.',
    stoppedMessage: 'Your assistant has been stopped.',
    start: 'Start Assistant',
    stop: 'Stop Assistant',
    deviceStatus: 'Device Status',
    camera: 'Camera',
    microphone: 'Microphone',
    off: 'Off',
    notConnected: 'Not connected yet',
    quickActions: 'Quick Actions',
    askQuestion: 'Ask a Question',
    talk: 'Talk to your assistant',
    changeLanguage: 'Change Language',
    chooseLanguage: 'Choose your preferred language',
    footer: 'Walklin · Your world, understood.',
    connected: 'Connected',
  },
  French: {
    welcome: 'Bonjour, je suis Walklin.',
    description: 'Votre assistant visuel personnel, prêt à vous aider à comprendre le monde autour de vous.',
    inactive: 'Inactif',
    starting: 'Démarrage...',
    active: 'Actif',
    stopped: 'Arrêté',
    ready: 'Votre assistant est prêt.',
    preparing: 'Préparation de votre assistant.',
    helping: 'Votre assistant est prêt à vous aider.',
    stoppedMessage: 'Votre assistant a été arrêté.',
    start: 'Démarrer l’assistant',
    stop: 'Arrêter l’assistant',
    deviceStatus: 'État des appareils',
    camera: 'Caméra',
    microphone: 'Microphone',
    off: 'Désactivé',
    notConnected: 'Pas encore connecté',
    quickActions: 'Actions rapides',
    askQuestion: 'Poser une question',
    talk: 'Parlez à votre assistant',
    changeLanguage: 'Changer de langue',
    chooseLanguage: 'Choisissez votre langue préférée',
    footer: 'Walklin · Votre monde, compris.',
    connected: 'Connecté',
  },
};
// 3. INFORMATION FOR EACH STATE
const stateInfo: Record<
  AssistantState,
  { symbol: string; label: string; message: string }
> = {
  inactive: {
    symbol: '○',
    label: 'Inactive',
    message: 'Your assistant is ready when you are.',
  },
  starting: {
    symbol: '◌',
    label: 'Starting...',
    message: 'Preparing your assistant.',
  },
  active: {
    symbol: '●',
    label: 'Active',
    message: 'Your assistant is ready to help.',
  },
  stopped: {
    symbol: '○',
    label: 'Stopped',
    message: 'Your assistant has been stopped.',
  },
};

// 4. REUSABLE CAMERA AND MICROPHONE CARD
type StatusCardProps = {
  title: string;
  isOn: boolean;
};

function StatusCard({ title, isOn }: StatusCardProps) {
  return (
    <View style={styles.statusCard}>
      <Text style={styles.cardTitle}>{title}</Text>

      <View style={styles.statusRow}>
        <View
          style={[
            styles.smallDot,
            { backgroundColor: isOn ? colors.primary : colors.dim },
          ]}
        />

        <Text style={styles.cardStatus}>
          {isOn ? 'On' : 'Off'}
        </Text>
      </View>

      <Text style={styles.cardDescription}>
        {isOn ? 'Connected' : 'Not connected yet'}
      </Text>
    </View>
  );
}

// 5. REUSABLE QUICK ACTION CARD
type ActionCardProps = {
  title: string;
  subtitle: string;
  onPress: () => void;
};

function ActionCard({ title, subtitle, onPress }: ActionCardProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.actionCard,
        pressed && styles.pressed,
      ]}
      onPress={onPress}
      accessibilityRole="button"
    >
      <Text style={styles.actionTitle}>{title}</Text>
      <Text style={styles.actionSubtitle}>{subtitle}</Text>
    </Pressable>
  );
}

// 6. MAIN APPLICATION
export default function App() {
  const [state, setState] = useState<AssistantState>('inactive');
const [selectedLanguage, setSelectedLanguage] = useState<
  'English' | 'French'
>('English');
  const cameraOn = false;
  const micOn = false;

  const isActive = state === 'active';
  const isStarting = state === 'starting';
  const isOn = isActive || isStarting;

  const info = stateInfo[state];

  // 7. STARTING TIMER
  useEffect(() => {
    if (state !== 'starting') return;

    const timer = setTimeout(() => {
      setState('active');
    }, 1500);

    return () => clearTimeout(timer);
  }, [state]);

  // 8. ORB ANIMATION
  const pulse = useRef(new Animated.Value(1)).current;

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

  // 9. MAIN BUTTON ACTION
  function handleMainPress() {
    if (isActive) {
      setState('stopped');
    } else {
      setState('starting');
    }
  }

  // 10. QUICK ACTION MESSAGE
  function showComingSoon(feature: string) {
    Alert.alert(
      'Coming Soon',
      `${feature} will be available in a future version.`
    );
  }
  function handleLanguagePress() {
  Alert.alert(
    'Choose Language',
    `Current language: ${selectedLanguage}`,
    [
      {
        text: 'English',
        onPress: () => setSelectedLanguage('English'),
      },
      {
        text: 'French',
        onPress: () => setSelectedLanguage('French'),
      },
      {
        text: 'Cancel',
        style: 'cancel',
      },
    ]
  );
}

  // 11. SCREEN DESIGN
  return (
    <View style={styles.container}>
<StatusBar barStyle="light-content" />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* HEADER */}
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

        {/* WELCOME */}
        <View style={styles.welcomeSection}>
          <Text style={styles.welcomeTitle}>
            Hello, I'm Walklin.
          </Text>

          <Text style={styles.welcomeDescription}>
            Your personal visual assistant, ready to help you
            understand the world around you.
          </Text>
        </View>

        {/* ASSISTANT ORB */}
        <View style={styles.orbSection}>
          <Animated.View
            style={[
              styles.orb,
              {
                backgroundColor: isOn
                  ? colors.primary
                  : colors.dim,
                transform: [{ scale: pulse }],
              },
            ]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text style={styles.orbSymbol}>{info.symbol}</Text>
          </Animated.View>

          <Text style={styles.assistantStatus}>
            {info.label}
          </Text>

          <Text
            style={styles.assistantMessage}
            accessibilityLiveRegion="polite"
          >
            {info.message}
          </Text>
        </View>

        {/* MAIN BUTTON */}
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
            {isActive
              ? 'Stop Assistant'
              : isStarting
                ? 'Starting...'
                : 'Start Assistant'}
          </Text>
        </Pressable>

        {/* DEVICE STATUS */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Device Status</Text>

          <View style={styles.statusCards}>
            <StatusCard title="Camera" isOn={cameraOn} />
            <StatusCard title="Microphone" isOn={micOn} />
          </View>
        </View>

        {/* QUICK ACTIONS */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Quick Actions</Text>

          <View style={styles.actionCards}>
            <ActionCard
              title="Ask a Question"
              subtitle="Talk to your assistant"
              onPress={() => showComingSoon('Ask a Question')}
            />

            <ActionCard
  title="Change Language"
  subtitle={`Current language: ${selectedLanguage}`}
  onPress={handleLanguagePress}
/>
          </View>
        </View>

        {/* FOOTER */}
        <Text style={styles.footer}>
          Walklin · Your world, understood.
        </Text>
      </ScrollView>
    </View>
  );
}

// 12. STYLES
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

  statusCard: {
    flex: 1,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 20,
    padding: 16,
  },

  cardTitle: {
    color: colors.muted,
    fontSize: 14,
    marginBottom: 14,
  },

  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 6,
  },

  smallDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  cardStatus: {
    color: colors.text,
    fontSize: 17,
    fontWeight: 'bold',
  },

  cardDescription: {
    color: colors.dim,
    fontSize: 12,
  },

  actionCards: {
    gap: 12,
  },

  actionCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    padding: 18,
  },

  actionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 6,
  },

  actionSubtitle: {
    color: colors.muted,
    fontSize: 13,
  },

  footer: {
    color: colors.dim,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
  },
});
