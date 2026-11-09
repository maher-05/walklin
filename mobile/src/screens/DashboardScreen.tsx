// React hooks for state, effects, and animation references
import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// React Native components
import {
  Alert,
  Animated,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

// Camera preview and permission handling
import { CameraView, useCameraPermissions } from 'expo-camera';
import {
  AudioModule,
  useAudioRecorder,
  useAudioRecorderState,
  RecordingPresets,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from 'expo-audio';

// Reusable components
import ActionCard from '../components/ActionCard';
import StatusCard from '../components/StatusCard';

// Shared constants and types
import colors from '../constants/colors';
import translations from '../constants/translations';
import type { AssistantState, Language } from '../types/assistant';
import { speak, stopSpeaking } from '../services/speechService';

type SavedQuestion = { id: string; text: string; createdAt: string };
const QUESTION_HISTORY_KEY = '@walklin/questionHistory';

// Props received from AppNavigator
type DashboardScreenProps = {
  selectedLanguage: Language;
  voiceFeedbackEnabled: boolean;
  onOpenSettings: () => void;
};

// Main dashboard component
export default function DashboardScreen({
  selectedLanguage,
  voiceFeedbackEnabled,
  onOpenSettings,
}: DashboardScreenProps) {

  // Current assistant state
  const [state, setState] = useState<AssistantState>('inactive');

  // Local question interface (AI backend is not connected yet)
  const [questionModalVisible, setQuestionModalVisible] = useState(false);
  const [questionText, setQuestionText] = useState('');
  const [submittedQuestions, setSubmittedQuestions] = useState<SavedQuestion[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const historyScrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);

  useEffect(() => {
    let mounted = true;
    async function loadHistory() {
      try {
        const stored = await AsyncStorage.getItem(QUESTION_HISTORY_KEY);
        if (stored) {
          const parsed: unknown = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            const valid = parsed.filter((item): item is SavedQuestion =>
              item !== null && typeof item === 'object' &&
              typeof item.id === 'string' && typeof item.text === 'string' &&
              typeof item.createdAt === 'string'
            );
            if (mounted) setSubmittedQuestions(valid);
          }
        }
      } catch (error) {
        console.error('Could not load question history:', error);
      } finally {
        if (mounted) setHistoryLoaded(true);
      }
    }
    void loadHistory();
    return () => { mounted = false; };
  }, []);

  const submitQuestion = async () => {
    const trimmed = questionText.trim();
    if (!trimmed || !historyLoaded || historyBusy) return;
    const now = new Date();
    const entry: SavedQuestion = {
      id: `${now.getTime()}-${Math.random().toString(36).slice(2, 9)}`,
      text: trimmed,
      createdAt: now.toISOString(),
    };
    const updated = [...submittedQuestions, entry];
    setHistoryBusy(true);
    try {
      await AsyncStorage.setItem(QUESTION_HISTORY_KEY, JSON.stringify(updated));
      setSubmittedQuestions(updated);
      setQuestionText('');
      const french = String(selectedLanguage).toLowerCase().startsWith('fr');
      if (voiceFeedbackEnabled) {
        await speak(
          french
            ? "Votre question a été enregistrée. Le service d'intelligence artificielle n'est pas encore connecté."
            : 'Your question has been saved. AI responses are not connected yet.',
          french ? 'french' : 'english'
        );
      }
    } catch (error) {
      console.error('Could not save question:', error);
      Alert.alert('Save Error', 'Could not save the question. Please try again.');
    } finally {
      setHistoryBusy(false);
    }
  };

  const clearQuestionHistory = () => {
    const french = String(selectedLanguage).toLowerCase().startsWith('fr');
    Alert.alert(
      french ? 'Effacer les questions ?' : 'Clear question history?',
      french ? 'Toutes les questions enregistrées seront supprimées.' : 'All saved questions will be deleted.',
      [
        { text: french ? 'Annuler' : 'Cancel', style: 'cancel' },
        {
          text: french ? 'Effacer' : 'Clear', style: 'destructive',
          onPress: () => {
            if (historyBusy) return;
            setHistoryBusy(true);
            void (async () => {
              try {
                await AsyncStorage.removeItem(QUESTION_HISTORY_KEY);
                setSubmittedQuestions([]);
              } catch (error) {
                console.error('Could not clear question history:', error);
                Alert.alert('Error', 'Could not clear question history.');
              } finally {
                setHistoryBusy(false);
              }
            })();
          },
        },
      ]
    );
  };

  // Check and request camera permission
  const [permission, requestPermission] = useCameraPermissions();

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

  // Check microphone permission when the screen loads
  useEffect(() => {
    const checkMicrophonePermission = async () => {
      const status = await AudioModule.getRecordingPermissionsAsync();
      setMicPermission(status.granted);
    };

    checkMicrophonePermission();
  }, []);

  // Request microphone permission when needed
  const requestMicPermission = async () => {
    const status = await AudioModule.requestRecordingPermissionsAsync();
    setMicPermission(status.granted);
  };

  // Start recording audio
  const startRecording = async () => {
    try {
      if (!micPermission) {
        await requestMicPermission();
        return;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
    } catch (error) {
      Alert.alert('Recording Error', 'Could not start recording.');
    }
  };

  // Stop recording audio
  const stopRecording = async () => {
    try {
      await audioRecorder.stop();

      const uri = audioRecorder.uri;
      setRecordingUri(uri ?? null);

      if (uri) {
        audioPlayer.replace(uri);
      }

      Alert.alert(
        'Recording Saved',
        uri ? 'Your recording is ready to play.' : 'Recording location unavailable.'
      );
    } catch (error) {
      Alert.alert('Recording Error', 'Could not stop recording.');
    }
  };

  // Play or pause the saved recording
  const togglePlayback = () => {
    if (!recordingUri) {
      Alert.alert('No Recording', 'Record audio first.');
      return;
    }

    if (playerStatus.playing) {
      audioPlayer.pause();
    } else {
      audioPlayer.play();
    }
  };

  // Get translations for the selected language
  const t = translations[selectedLanguage];
  const isFrench = String(selectedLanguage).toLowerCase() === 'french' || String(selectedLanguage).toLowerCase() === 'fr';

  // Device states
  const cameraOn = permission?.granted ?? false;
  const micOn = micPermission ?? false;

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
  async function handleMainPress() {
    const isFrench = String(selectedLanguage).toLowerCase().startsWith('fr');

    if (isActive) {
      setState('stopped');

      if (voiceFeedbackEnabled) await speak(
        isFrench
          ? 'Assistant Walklin arrêté.'
          : 'Walklin assistant stopped.',
        isFrench ? 'french' : 'english'
      );
    } else {
      setState('starting');

      if (voiceFeedbackEnabled) await speak(
        isFrench
          ? 'Démarrage de l’assistant Walklin.'
          : 'Starting Walklin assistant.',
        isFrench ? 'french' : 'english'
      );
    }
  }

  useEffect(() => {
    return () => {
      void stopSpeaking();
    };
  }, []);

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
            accessibilityLabel={isFrench ? `État de l’assistant : ${assistantInfo.label}. ${assistantInfo.message}` : `Assistant status: ${assistantInfo.label}. ${assistantInfo.message}`}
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
          accessibilityHint={isFrench ? "Appuyez deux fois pour changer l’état de l’assistant" : "Double tap to change assistant status"}
          accessibilityState={{ disabled: isStarting }}
          accessibilityLabel={
            isFrench ? (isActive ? 'Arrêter l’assistant' : 'Démarrer l’assistant') : (isActive ? 'Stop assistant' : 'Start assistant')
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
        {/* Live camera preview */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Camera Preview</Text>

          {!permission ? (
            <Text style={styles.cameraMessage}>
              Checking camera permission...
            </Text>
          ) : !permission.granted ? (
            <Pressable
              style={styles.cameraButton}
              onPress={requestPermission}
              accessibilityRole="button"
              accessibilityLabel={isFrench ? "Autoriser l’accès à la caméra" : "Allow camera access"}
              accessibilityHint={isFrench ? "Ouvre la demande d’autorisation" : "Opens the camera permission request"}
            >
              <Text style={styles.cameraButtonText}>
                Allow Camera Access
              </Text>
            </Pressable>
          ) : (
            <View style={styles.cameraContainer}>
              <CameraView
                style={styles.camera}
                facing="back"
                accessible={false}
                importantForAccessibility="no-hide-descendants"
              />
            </View>
          )}
        </View>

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

        {/* Microphone recording */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Microphone</Text>

          <Text style={styles.cameraMessage} accessibilityLiveRegion="polite">
            {recorderState.isRecording
              ? 'Recording audio...'
              : 'Microphone ready'}
          </Text>

          <View style={styles.recordingControls}>
            <Pressable
              style={[styles.recordingButton, recorderState.isRecording && styles.recordingStopButton]}
              onPress={recorderState.isRecording ? stopRecording : startRecording}
              accessibilityRole="button"
              accessibilityLabel={isFrench ? (recorderState.isRecording ? "Arrêter l’enregistrement" : "Commencer l’enregistrement") : (recorderState.isRecording ? "Stop recording" : "Start recording")}
              accessibilityHint={isFrench ? "Appuyez deux fois pour contrôler le microphone" : "Double tap to start or stop recording"}
            >
              <Text style={styles.recordingButtonText}>
                {recorderState.isRecording ? 'Stop Recording' : 'Start Recording'}
              </Text>
            </Pressable>

            {recordingUri && !recorderState.isRecording && (
              <Pressable
                style={[styles.recordingButton, styles.playbackButton]}
                onPress={togglePlayback}
                accessibilityRole="button"
                accessibilityLabel={isFrench ? (playerStatus.playing ? "Mettre la lecture en pause" : "Écouter l’enregistrement") : (playerStatus.playing ? "Pause playback" : "Play recording")}
                accessibilityHint={isFrench ? "Appuyez deux fois pour contrôler la lecture audio" : "Double tap to play or pause your recording"}
              >
                <Text style={styles.playbackButtonText}>
                  {playerStatus.playing ? 'Pause Playback' : 'Play Recording'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {/* Dashboard quick actions */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.quickActions}</Text>

          <View style={styles.actionCards}>
            <ActionCard
              title={t.askQuestion}
              subtitle={t.talk}
              onPress={() => {
                setQuestionModalVisible(true);

                const isFrench = String(selectedLanguage).toLowerCase().startsWith('fr');

                if (voiceFeedbackEnabled) void speak(
                  isFrench
                    ? 'Posez votre question dans le champ de texte.'
                    : 'Enter your question in the text field.',
                  isFrench ? 'french' : 'english'
                );
              }}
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

      {/* Ask a Question: text interface, ready for future backend integration */}
      <Modal
        visible={questionModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setQuestionModalVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.questionOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.questionPanel} accessibilityViewIsModal>
            <View style={styles.questionHeader}>
              <Text style={styles.questionTitle}>{t.askQuestion}</Text>
              <Pressable
                onPress={() => setQuestionModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel={isFrench ? 'Fermer la fenêtre de question' : 'Close question dialog'}
                accessibilityHint={isFrench ? "Retourner au tableau de bord" : "Return to the dashboard"}
                hitSlop={12}
              >
                <Text style={styles.questionClose}>✕</Text>
              </Pressable>
            </View>
            <Text style={styles.questionHint}>
              {isFrench
                ? 'Posez une question. Les réponses IA ne sont pas encore connectées.'
                : 'Enter a question. AI answers are not connected yet.'}
            </Text>
            <View style={styles.historyHeader}>
              <Text style={styles.historyHeading} accessibilityRole="header">
                {isFrench ? 'Historique des questions' : 'Question History'}
              </Text>
              {submittedQuestions.length > 0 && (
                <Pressable
                  onPress={clearQuestionHistory}
                  disabled={historyBusy}
                  accessibilityRole="button"
                  accessibilityLabel={isFrench ? 'Effacer l’historique' : 'Clear history'}
                  accessibilityHint={isFrench ? 'Demande confirmation avant de supprimer les questions' : 'Asks for confirmation before deleting saved questions'}
                  accessibilityState={{ disabled: historyBusy }}
                  style={styles.clearHistoryButton}
                >
                  <Text style={styles.clearHistoryText}>{isFrench ? 'Effacer' : 'Clear History'}</Text>
                </Pressable>
              )}
            </View>
            <ScrollView
              ref={historyScrollRef}
              style={styles.questionHistory}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => historyScrollRef.current?.scrollToEnd({ animated: true })}
              accessibilityLabel={isFrench ? 'Historique des questions' : 'Question history'}
            >
              {!historyLoaded ? (
                <Text style={styles.questionPending}>{isFrench ? 'Chargement...' : 'Loading history...'}</Text>
              ) : submittedQuestions.length === 0 ? (
                <Text style={styles.questionPending}>
                  {isFrench ? 'Aucune question enregistrée.' : 'No saved questions yet.'}
                </Text>
              ) : submittedQuestions.map((question) => {
                const time = new Date(question.createdAt);
                const timeLabel = Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString(
                  isFrench ? 'fr-FR' : 'en-US', { hour: '2-digit', minute: '2-digit' }
                );
                return (
                  <View key={question.id} style={styles.questionEntry}>
                    <View
                      style={styles.userBubble}
                      accessible
                      accessibilityLabel={`${isFrench ? 'Votre question' : 'Your question'}: ${question.text}. ${timeLabel}`}
                    >
                      <Text style={styles.questionEntryLabel}>{isFrench ? 'Vous' : 'You'}</Text>
                      <Text style={styles.questionEntryText}>{question.text}</Text>
                      <Text style={styles.questionTime}>{timeLabel}</Text>
                    </View>
                    <View
                      style={styles.pendingBubble}
                      accessible
                      accessibilityLabel={isFrench ? 'Walklin : réponse indisponible, serveur IA non connecté' : 'Walklin: answer unavailable, AI backend not connected'}
                    >
                      <Text style={styles.questionEntryLabel}>Walklin</Text>
                      <Text style={styles.questionPending}>
                        {isFrench
                          ? 'Réponse indisponible : serveur IA non connecté.'
                          : 'Answer unavailable: AI backend not connected.'}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
            <TextInput
              style={styles.questionInput}
              value={questionText}
              onChangeText={setQuestionText}
              placeholder={isFrench ? 'Écrivez votre question...' : 'Type your question...'}
              placeholderTextColor={colors.muted}
              multiline
              maxLength={500}
              accessibilityLabel={isFrench ? "Champ de saisie de la question" : "Question text field"}
              accessibilityHint={isFrench ? "Écrivez une question à envoyer" : "Type a question to submit"}
            />
            <Pressable
              style={[styles.questionSubmit, (!questionText.trim() || !historyLoaded || historyBusy) && styles.questionSubmitDisabled]}
              onPress={submitQuestion}
              disabled={!questionText.trim() || !historyLoaded || historyBusy}
              accessibilityRole="button"
              accessibilityState={{ disabled: !questionText.trim() || !historyLoaded || historyBusy }}
              accessibilityLabel={isFrench ? "Envoyer la question" : "Submit question"}
            >
              <Text style={styles.questionSubmitText}>
                {isFrench ? 'Envoyer la question' : 'Submit Question'}
              </Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
    minHeight: 72,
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
  cameraMessage: {
    color: colors.muted,
    fontSize: 14,
  },
  cameraButton: {
    minHeight: 48,
    backgroundColor: colors.primary,
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
  },
  cameraButtonText: {
    color: colors.background,
    fontSize: 15,
    fontWeight: 'bold',
  },
  recordingControls: {
    gap: 12,
    marginTop: 12,
  },
  recordingButton: {
    minHeight: 52,
    backgroundColor: colors.primary,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  recordingStopButton: {
    backgroundColor: colors.danger,
  },
  recordingButtonText: {
    color: colors.background,
    fontSize: 15,
    fontWeight: 'bold',
  },
  playbackButton: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  playbackButtonText: {
    color: colors.primary,
    fontSize: 15,
    fontWeight: 'bold',
  },
  cameraContainer: {
    height: 240,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: colors.card,
  },
  camera: {
    flex: 1,
  },
  questionOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
  questionPanel: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    maxHeight: '85%',
    minHeight: 360,
  },
  questionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  questionTitle: { color: colors.text, fontSize: 22, fontWeight: 'bold' },
  questionClose: { color: colors.text, fontSize: 24, padding: 8 },
  questionHint: { color: colors.muted, fontSize: 14, marginBottom: 16 },
  questionHistory: { flexGrow: 0, maxHeight: 300, marginBottom: 12 },
  historyHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 12 },
  historyHeading: { color: colors.text, fontSize: 16, fontWeight: 'bold', flexShrink: 1 },
  clearHistoryButton: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: colors.danger, borderRadius: 10 },
  clearHistoryText: { color: colors.danger, fontWeight: 'bold' },
  userBubble: { backgroundColor: colors.card, borderColor: colors.primary, borderWidth: 1, borderRadius: 12, padding: 12, alignSelf: 'flex-end', maxWidth: '92%', marginBottom: 8 },
  pendingBubble: { backgroundColor: colors.background, borderRadius: 12, padding: 12, alignSelf: 'flex-start', maxWidth: '92%' },
  questionTime: { color: colors.muted, fontSize: 12, textAlign: 'right' },
  questionEntry: {
    marginBottom: 16,
  },
  questionEntryLabel: { color: colors.primary, fontWeight: 'bold', marginBottom: 6 },
  questionEntryText: { color: colors.text, fontSize: 15, marginBottom: 8 },
  questionPending: { color: colors.muted, fontSize: 12 },
  questionInput: {
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    padding: 14,
    minHeight: 90,
    textAlignVertical: 'top',
    marginBottom: 12,
  },
  questionSubmit: {
    backgroundColor: colors.primary,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
  },
  questionSubmitDisabled: { opacity: 0.4 },
  questionSubmitText: { color: colors.background, fontWeight: 'bold' },
});
