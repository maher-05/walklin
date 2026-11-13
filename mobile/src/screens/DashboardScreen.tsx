// React hooks for state, effects, and animation references
import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// React Native components
import {
  Alert,
  AccessibilityInfo,
  AppState,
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
import { useCameraPermissions } from 'expo-camera';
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
import LinkedDashboards from '../components/LinkedDashboards';
import StatusCard from '../components/StatusCard';

// Shared constants and types
import colors from '../constants/colors';
import translations from '../constants/translations';
import type { AssistantState, Language } from '../types/assistant';
import { speak, stopSpeaking, subscribeSpeech, type SpeechStatus } from '../services/speechService';
import {
  ApiError,
  checkBackend,
  pairMobile,
  createSession,
  endSession,
  type PairedDevice,
  type WalklinSession,
} from '../services/walklinApi';

import {
  captureCamera,
  createPublisherConnection,
  negotiatePublisher,
} from '../services/webrtcService';

import { RTCView } from 'react-native-webrtc';
import type {
  MediaStream,
  RTCPeerConnection,
} from 'react-native-webrtc';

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
  const preferencesRef = useRef({ selectedLanguage, voiceFeedbackEnabled });
  useEffect(() => {
    preferencesRef.current = { selectedLanguage, voiceFeedbackEnabled };
  }, [selectedLanguage, voiceFeedbackEnabled]);

  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  useEffect(() => subscribeSpeech(setSpeechStatus), []);

  // Current assistant state
  const [state, setState] = useState<AssistantState>('inactive');

  // Backend pairing and connection state
  const [pairedDevice, setPairedDevice] = useState<PairedDevice | null>(null);
  const [authenticationNotice, setAuthenticationNotice] = useState<'expired' | 'cleanup-unconfirmed' | null>(null);

  // The six-digit pairing code entered by the user
  const [pairingCode, setPairingCode] = useState('');

  // Controls whether the pairing popup is visible
  const [pairingModalVisible, setPairingModalVisible] = useState(false);

  // Prevents repeated pairing requests
  const [pairingBusy, setPairingBusy] = useState(false);

  // Stores the current backend session
  const [activeSession, setActiveSession] = useState<WalklinSession | null>(null);

  // Keep references to the real camera stream and WebRTC connection.
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);

  const mountedRef = useRef(true);
  const operationRef = useRef(false);
  const generationRef = useRef(0);
  const sessionRef = useRef<{ session: WalklinSession; token: string } | null>(null);
  const connectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const recordingBusyRef = useRef(false);
  const pairingBusyRef = useRef(false);

  // Indicates whether the backend is reachable
  const [backendOnline, setBackendOnline] = useState(false);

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
      const french = ['fr', 'french'].includes(String(selectedLanguage).toLowerCase());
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
    const french = ['fr', 'french'].includes(String(selectedLanguage).toLowerCase());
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

  // Pair the mobile device with the Walklin backend
  const handlePairDevice = async () => {
    const code = pairingCode.trim();

    // Pairing codes must contain exactly six digits
    if (!/^\d{6}$/.test(code)) {
      Alert.alert(
        'Invalid Code',
        'Please enter a valid six-digit pairing code.'
      );
      return;
    }

    // Prevent multiple requests at the same time
    if (pairingBusyRef.current) return;
    pairingBusyRef.current = true;

    setPairingBusy(true);

    try {
      // Check that the backend is reachable
      await checkBackend();
      setBackendOnline(true);

      // Exchange the pairing code for an access token
      const device = await pairMobile(code);

      // Save the paired device in React state
      if (!mountedRef.current) return;
      setPairedDevice(device);
      setAuthenticationNotice(null);

      // Clear the code and close the pairing popup
      setPairingCode('');
      setPairingModalVisible(false);

      Alert.alert(
        'Connected Successfully',
        'Your phone is now paired with Walklin.'
      );
    } catch (error) {
      console.error('Walklin pairing failed:', error);

      Alert.alert(
        'Connection Failed',
        error instanceof Error
          ? error.message
          : 'Could not connect to the Walklin backend.'
      );
    } finally {
      pairingBusyRef.current = false;
      if (mountedRef.current) setPairingBusy(false);
    }
  };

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
      if (mountedRef.current) setMicPermission(status.granted);
    };

    void checkMicrophonePermission().catch(() => { if (mountedRef.current) setMicPermission(false); });
  }, []);

  // Request microphone permission when needed
  const requestMicPermission = async () => {
    const status = await AudioModule.requestRecordingPermissionsAsync();
    setMicPermission(status.granted);
    return status.granted;
  };

  // Start recording audio
  const startRecording = async () => {
    if (recordingBusyRef.current || operationRef.current) return;
    const generation = generationRef.current;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    try {
      if (!micPermission && !await requestMicPermission()) {
        Alert.alert(isFrench ? 'Microphone refusé' : 'Microphone denied', isFrench ? 'Autorisez le microphone dans les paramètres Android.' : 'Allow microphone access in Android settings.');
        return;
      }
      if (!mountedRef.current) return;
      await stopSpeaking();
      audioPlayer.pause();

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await audioRecorder.prepareToRecordAsync();
      if (mountedRef.current && generationRef.current === generation) {
        audioRecorder.record();
      } else {
        await audioRecorder.stop().catch(() => {});
        await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      }
    } catch (error) {
      Alert.alert(isFrench ? 'Erreur audio' : 'Recording error', isFrench ? 'Enregistrement impossible.' : 'Could not start recording.');
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    } finally {
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
    }
  };

  // Stop recording audio
  const stopRecording = async () => {
    if (recordingBusyRef.current) return;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    try {
      await audioRecorder.stop();

      const uri = audioRecorder.uri;
      setRecordingUri(uri ?? null);

      if (uri) {
        audioPlayer.replace(uri);
      }

      Alert.alert(
        isFrench ? 'Enregistrement local' : 'Local recording saved',
        uri ? (isFrench ? 'Prêt à écouter. Aucun audio envoyé au serveur.' : 'Ready to play. No audio was sent to the server.') : (isFrench ? 'Fichier indisponible.' : 'Recording location unavailable.')
      );
    } catch (error) {
      Alert.alert(isFrench ? 'Erreur audio' : 'Recording error', isFrench ? 'Arrêt impossible.' : 'Could not stop recording.');
    } finally {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      recordingBusyRef.current = false;
      if (mountedRef.current) setRecordingBusy(false);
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
  const cameraOn = state === 'active';
  const micOn = recorderState.isRecording;

  // Check the assistant's current status
  const [sessionSeconds, setSessionSeconds] = useState(0);
  useEffect(() => {
    if (!activeSession) { setSessionSeconds(0); return; }
    const update = () => setSessionSeconds(Math.max(0, Math.floor((Date.now() - Date.parse(activeSession.started_at)) / 1000)));
    update(); const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [activeSession]);
  const isActive = state === 'active' || (state === 'error' && activeSession !== null);
  const isStarting = state === 'starting' || state === 'stopping';
  const isOn = isActive || isStarting;

  // Information displayed for each assistant state
  const assistantInfo = recorderState.isRecording ? { symbol: '●', label: isFrench ? 'Enregistrement' : 'Recording', message: isFrench ? 'Audio local, sans reconnaissance vocale.' : 'Local audio; speech recognition unavailable.' } : speechStatus === 'speaking' ? { symbol: '?', label: isFrench ? 'Parole' : 'Speaking', message: isFrench ? 'Annonce vocale en cours.' : 'Speaking an announcement.' } : {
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
    stopping: { symbol: '...', label: isFrench ? 'Arrêt...' : 'Stopping...', message: isFrench ? 'Fermeture de la session.' : 'Ending the session.' },
    error: { symbol: '!', label: isFrench ? 'Erreur' : 'Error', message: isFrench ? 'Vérifiez la connexion et réessayez.' : 'Check the connection and retry.' },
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

  // Reference used to animate the assistant orb
  const pulse = useRef(new Animated.Value(1)).current;
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive) setReduceMotion(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { alive = false; subscription.remove(); };
  }, []);

  // Animate the orb while the assistant is active or starting
  useEffect(() => {
    if (!isOn || reduceMotion) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.05,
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
  }, [isOn, pulse, reduceMotion]);

  // Release the camera and close the WebRTC connection.
  function cleanupWebRTC() {
    if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
    connectionTimerRef.current = null;
    // Stop every camera or microphone track.
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => {
        track.stop();
      });

      cameraStreamRef.current = null;
    }

    // Close the connection to the backend.
    if (peerConnectionRef.current) {
      peerConnectionRef.current.onconnectionstatechange = null;
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }

    console.log('Walklin WebRTC resources cleaned up.');
  }

  function invalidateAuthentication() {
    const cleanupUnconfirmed = sessionRef.current !== null;
    generationRef.current += 1;
    cleanupWebRTC();
    void stopSpeaking();
    audioPlayer.pause();
    if (audioRecorder.isRecording) void audioRecorder.stop().catch(() => {});
    void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    sessionRef.current = null;
    setActiveSession(null);
    setState('inactive');
    setPairedDevice(null);
    setBackendOnline(false);
    setAuthenticationNotice(cleanupUnconfirmed ? 'cleanup-unconfirmed' : 'expired');
  }

  // A ref lock prevents duplicate taps before React renders the disabled state.
  async function handleMainPress() {
    if (operationRef.current || recordingBusyRef.current) return;
    operationRef.current = true;
    const generation = generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;
    const french = selectedLanguage === 'French';
    let session: WalklinSession | null = null;
    try {
      await stopSpeaking();
      audioPlayer.pause();
      if (sessionRef.current) cleanupWebRTC();
      if (audioRecorder.isRecording) await audioRecorder.stop().catch(() => {});
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      if (!current()) return;
      // Retain a failed-to-end session so Stop retries rather than creating another.
      if (sessionRef.current) {
        setState('stopping');
        cleanupWebRTC();
        const pending = sessionRef.current;
        await endSession(pending.session.session_id, pending.token);
        if (!current()) return;
        sessionRef.current = null;
        setActiveSession(null);
        setState('stopped');
        const preferences = preferencesRef.current;
        const stopFrench = preferences.selectedLanguage === 'French';
        if (preferences.voiceFeedbackEnabled) await speak(stopFrench ? 'Assistant Walklin arrêté.' : 'Walklin assistant stopped.', stopFrench ? 'french' : 'english');
        return;
      }
      if (!pairedDevice) { setPairingModalVisible(true); return; }
      setState('starting');
      const cameraPermission = permission?.granted ? permission : await requestPermission();
      if (!cameraPermission.granted) throw new Error(french ? 'Autorisez la caméra dans les paramètres Android.' : 'Allow camera access in Android settings.');
      if (!current()) return;
      session = await createSession(pairedDevice, french ? 'fr' : 'en');
      if (!current()) {
        await endSession(session.session_id, pairedDevice.access_token).catch(() => {});
        return;
      }
      sessionRef.current = { session, token: pairedDevice.access_token };
      setActiveSession(session);
      const stream = await captureCamera();
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      cameraStreamRef.current = stream;
      const peer = await createPublisherConnection(stream);
      if (!current()) { peer.close(); return; }
      peerConnectionRef.current = peer;
      let announced = false;
      const fail = () => {
        if (!current()) return;
        cleanupWebRTC();
        setState('error');
      };
      peer.onconnectionstatechange = () => {
        if (!current()) return;
        if (peer.connectionState === 'connected') {
          if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
          connectionTimerRef.current = null;
          setState('active');
          const preferences = preferencesRef.current;
          const announcementFrench = preferences.selectedLanguage === 'French';
          if (!announced && preferences.voiceFeedbackEnabled && !audioRecorder.isRecording) {
            announced = true;
            void speak(announcementFrench ? 'Diffusion Walklin connectée.' : 'Walklin stream connected.', announcementFrench ? 'french' : 'english');
          }
        } else if (peer.connectionState === 'disconnected') {
          setState('starting');
          if (!connectionTimerRef.current) connectionTimerRef.current = setTimeout(fail, 10000);
        } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') fail();
      };
      connectionTimerRef.current = setTimeout(fail, 60000);
      await negotiatePublisher(peer, session.session_id, pairedDevice.access_token);
      if (!current()) return;
      // Connection events, rather than SDP success, determine the active state.
    } catch (error) {
      if (!current()) return;
      cleanupWebRTC();
      if (error instanceof ApiError && error.status === 401) {
        invalidateAuthentication();
        return;
      }
      if (session && pairedDevice) {
        try {
          await endSession(session.session_id, pairedDevice.access_token);
          sessionRef.current = null;
        } catch (cleanupError) {
          if (current() && cleanupError instanceof ApiError && cleanupError.status === 401) {
            invalidateAuthentication();
            return;
          }
          // Other failures retain the session for an explicit Stop retry.
        }
      }
      if (!current()) return;
      if (!sessionRef.current) setActiveSession(null);
      setState('error');
      Alert.alert(french ? 'Erreur Walklin' : 'Walklin error', error instanceof Error ? error.message : (french ? 'Connexion impossible.' : 'Unable to connect.'));
    } finally { operationRef.current = false; }
  }

  useEffect(() => {
    mountedRef.current = true;
    const stopLocal = () => {
      generationRef.current += 1;
      cleanupWebRTC();
      void stopSpeaking();
      audioPlayer.pause();
      if (audioRecorder.isRecording) void audioRecorder.stop().catch(() => {});
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      const pending = sessionRef.current;
      if (pending) void endSession(pending.session.session_id, pending.token).then(() => {
        if (sessionRef.current !== pending) return;
        sessionRef.current = null;
        if (mountedRef.current) { setActiveSession(null); setState('stopped'); }
      }).catch(error => {
        if (!mountedRef.current || sessionRef.current !== pending) return;
        if (error instanceof ApiError && error.status === 401) invalidateAuthentication();
        else setState('error');
      });
      if (mountedRef.current) setState(pending ? 'stopping' : 'stopped');
    };
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') stopLocal();
    });
    return () => {
      mountedRef.current = false;
      subscription.remove();
      stopLocal();
    };
  }, [audioPlayer, audioRecorder]);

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


<Pressable
  style={styles.connectionBadge}
  onPress={() => {
    if (pairedDevice) {
      Alert.alert(
        'Walklin Connected',
        'Your phone is paired with the Walklin backend.'
      );
    } else {
      setPairingModalVisible(true);
    }
  }}
  accessibilityRole="button"
  accessibilityLabel={
    pairedDevice ? 'Walklin connected' : 'Connect Walklin'
  }
>
  <View
    style={[
      styles.connectionDot,
      pairedDevice && { backgroundColor: colors.primary },
    ]}
  />

  <Text style={styles.connectionText}>
    {pairedDevice
      ? isFrench ? 'Connecté' : 'Connected'
      : isFrench ? 'Non connecté' : 'Not connected'}
  </Text>
</Pressable>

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
          disabled={isStarting || recordingBusy}
          accessibilityRole="button"
          accessibilityHint={isFrench ? "Appuyez deux fois pour changer l’état de l’assistant" : "Double tap to change assistant status"}
          accessibilityState={{ disabled: isStarting || recordingBusy, busy: isStarting }}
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
            {isActive ? t.stop : state === 'stopping' ? (isFrench ? 'Arrêt...' : 'Stopping...') : isStarting ? t.starting : t.start}
          </Text>
        </Pressable>
        {activeSession && <Text accessibilityLiveRegion="none" style={styles.assistantMessage}>{isFrench ? 'Durée de session' : 'Session duration'} · {Math.floor(sessionSeconds / 60)}:{String(sessionSeconds % 60).padStart(2, '0')}</Text>}
        {activeSession && <Text selectable style={styles.cameraMessage} accessibilityLabel={isFrench ? 'ID de session' : 'Session ID'}>{activeSession.session_id}</Text>}
        <Text style={styles.cameraMessage}>{isFrench ? 'Activation Hey Walklin indisponible. Utilisez le bouton Démarrer.' : 'Hey Walklin activation unavailable. Use Start Assistant.'}</Text>
        {/* Live camera preview */}
        {authenticationNotice && <Text accessibilityRole="alert" style={styles.cameraMessage}>
          {isFrench ? 'Authentification expirée. Appairez à nouveau le téléphone.' : 'Authentication expired. Pair your phone again.'}
          {authenticationNotice === 'cleanup-unconfirmed' && (isFrench ? ' La caméra locale est arrêtée ; la fermeture de la session sur le serveur n’a pas pu être confirmée.' : ' Local camera has stopped; remote session cleanup could not be confirmed.')}
        </Text>}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{isFrench ? 'Aperçu caméra' : 'Camera preview'}</Text>

          {!permission ? (
            <Text style={styles.cameraMessage}>
              {isFrench ? 'Vérification de la caméra...' : 'Checking camera permission...'}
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
                {isFrench ? 'Autoriser la caméra' : 'Allow camera access'}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.cameraContainer}>
              {state === 'active' && cameraStreamRef.current ? (
                <RTCView style={styles.camera} streamURL={cameraStreamRef.current.toURL()} objectFit="contain" />
              ) : <View style={[styles.camera, { justifyContent: 'center', padding: 20 }]}>
                <Text style={styles.cameraMessage}>{isFrench ? 'La caméra démarre avec l’assistant.' : 'The camera starts with the assistant.'}</Text>
              </View>}
            </View>
          )}
        </View>

        {/* Camera and microphone status */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t.deviceStatus}</Text>
          <Text style={styles.permissionText}>{isFrench ? 'Autorisations' : 'Permissions'} · {t.camera}: {permission?.granted ? (isFrench ? 'accordée' : 'allowed') : (isFrench ? 'requise' : 'required')} · {t.microphone}: {micPermission ? (isFrench ? 'accordée' : 'allowed') : (isFrench ? 'requise' : 'required')}</Text>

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
          <Text style={styles.sectionTitle}>{t.microphone}</Text>

          <Text style={styles.cameraMessage} accessibilityLiveRegion="polite">
            {recorderState.isRecording
              ? (isFrench ? 'Enregistrement local...' : 'Recording locally...')
              : (isFrench ? 'Audio local. Reconnaissance vocale indisponible.' : 'Local audio. Speech recognition unavailable.')}
          </Text>

          <View style={styles.recordingControls}>
            <Pressable
              style={[styles.recordingButton, recorderState.isRecording && styles.recordingStopButton]}
              disabled={recordingBusy || isStarting}
              accessibilityState={{ disabled: recordingBusy || isStarting, busy: recordingBusy }}
              onPress={recorderState.isRecording ? stopRecording : startRecording}
              accessibilityRole="button"
              accessibilityLabel={isFrench ? (recorderState.isRecording ? "Arrêter l’enregistrement" : "Commencer l’enregistrement") : (recorderState.isRecording ? "Stop recording" : "Start recording")}
              accessibilityHint={isFrench ? "Appuyez deux fois pour contrôler le microphone" : "Double tap to start or stop recording"}
            >
              <Text style={styles.recordingButtonText}>
                {isFrench ? (recorderState.isRecording ? 'Arrêter l’enregistrement' : 'Enregistrer') : (recorderState.isRecording ? 'Stop Recording' : 'Start Recording')}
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
                  {isFrench ? (playerStatus.playing ? 'Pause' : 'Écouter') : (playerStatus.playing ? 'Pause Playback' : 'Play Recording')}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{isFrench ? 'Accès aux caméras' : 'Camera access'}</Text>
          {pairedDevice ? <LinkedDashboards key={pairedDevice.access_token} token={pairedDevice.access_token} french={isFrench} onAuthLost={invalidateAuthentication} /> : <Text style={styles.cameraMessage}>{isFrench ? 'Appairez le téléphone avant d’associer un tableau de bord.' : 'Pair your phone before linking a dashboard.'}</Text>}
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

        {(speechStatus === 'error' || speechStatus === 'unavailable') && <Text accessibilityLiveRegion="polite" style={styles.cameraMessage}>{isFrench ? 'Voix indisponible. Vérifiez les langues de synthèse vocale Android.' : 'Voice unavailable. Check Android text-to-speech languages.'}</Text>}
        {/* App footer */}
        <Text style={styles.footer}>{t.footer}</Text>
      </ScrollView>

      {/* Walklin backend pairing popup */}
      <Modal
        visible={pairingModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPairingModalVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.questionOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.questionPanel} accessibilityViewIsModal>
            <View style={styles.questionHeader}>
              <Text style={styles.questionTitle}>
                {isFrench ? 'Connecter Walklin' : 'Connect Walklin'}
              </Text>

              <Pressable
                onPress={() => setPairingModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel={isFrench ? 'Fermer' : 'Close'}
              >
                <Text style={styles.questionClose}>✕</Text>
              </Pressable>
            </View>

            <Text style={styles.questionHint}>
              {isFrench
                ? 'Entrez le code à six chiffres affiché par le serveur Walklin.'
                : 'Enter the six-digit code displayed by the Walklin server.'}
            </Text>

            <TextInput
              style={styles.pairingInput}
              value={pairingCode}
              onChangeText={setPairingCode}
              placeholder="000000"
              placeholderTextColor={colors.muted}
              keyboardType="number-pad"
              maxLength={6}
              autoFocus
              editable={!pairingBusy}
              accessibilityLabel={isFrench ? 'Code à six chiffres' : 'Six-digit pairing code'}
            />

            <Pressable
              style={[
                styles.questionSubmit,
                (pairingBusy || !/^\d{6}$/.test(pairingCode)) &&
                  styles.questionSubmitDisabled,
              ]}
              onPress={handlePairDevice}
              disabled={pairingBusy || !/^\d{6}$/.test(pairingCode)}
              accessibilityRole="button"
            >
              <Text style={styles.questionSubmitText}>
                {pairingBusy
                  ? isFrench ? 'Connexion...' : 'Connecting...'
                  : isFrench ? 'Connecter' : 'Connect'}
              </Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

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
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingTop: 24,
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
    paddingVertical: 32,
    paddingHorizontal: 20,
    borderRadius: 28,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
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
    minHeight: 60,
    height: 60,
    borderRadius: 18,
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
    flexWrap: 'wrap',
    gap: 12,
  },
  permissionText: { color: colors.muted, fontSize: 12, lineHeight: 20, marginBottom: 14 },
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
  pairingInput: {
  backgroundColor: colors.background,
  borderWidth: 1,
  borderColor: colors.primary,
  borderRadius: 12,
  color: colors.text,
  fontSize: 26,
  fontWeight: 'bold',
  letterSpacing: 8,
  textAlign: 'center',
  padding: 16,
  marginBottom: 20,
},
});
