import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useCameraPermissions } from 'expo-camera';
import type { MediaStream, RTCPeerConnection } from 'react-native-webrtc';
import { ApiError, autoEnrollMobile, createSession, endSession, transcribeAudio, askWalklin, runOcr, detectObjects, isMemoryAuthorizationError, type PairedDevice, type WalklinSession, type TranscriptionResponse, type AskResponse, type OCRResponse, type ObjectsResponse } from '../services/walklinApi';
import { switchCamera, captureCamera, createPublisherConnection, installPublisherDiagnostics, negotiatePublisher } from '../services/webrtcService';
import { speak, stopSpeaking, subscribeSpeech, type SpeechStatus } from '../services/speechService';
import { errorFeedback } from '../services/errorFeedback';
import copy from '../constants/copy';
import type { AssistantState, Language } from '../types/assistant';
import { releaseWakeAudio } from '../services/wakeAudioGuard';
import { useLocalAudio } from './useLocalAudio';
import { getOrRegisterMemoryIdentity, type MemoryIdentity } from '../services/memoryIdentity';

const isPhoneAuthFailure = (error: unknown) => error instanceof ApiError &&
  error.status === 401 && error.code === 'invalid_bearer';
import { registerMemoryIdentity } from '../services/walklinApi';

function authenticationExpired(expiresAt: number) {
  return Date.now() >= expiresAt;
}

/** Mounted once above routes; owns the existing publisher and its operation fence. */
export function useAssistantSession(selectedLanguage: Language, voiceFeedbackEnabled: boolean, backend?: { isSwitching(): boolean; clearAuthorization(): void }) {
  const preferencesRef = useRef({ selectedLanguage, voiceFeedbackEnabled });
  useEffect(() => { preferencesRef.current = { selectedLanguage, voiceFeedbackEnabled }; }, [selectedLanguage, voiceFeedbackEnabled]);
  const [state, setState] = useState<AssistantState>('inactive');
  const [cameraSwitching, setCameraSwitching] = useState(false);
  const cameraSwitchLock = useRef(false);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  useEffect(() => subscribeSpeech(setSpeechStatus), []);
  const [pairedDevice, setPairedDevice] = useState<PairedDevice | null>(null);
  const [memoryIdentity, setMemoryIdentity] = useState<MemoryIdentity | null>(null);
  const [memoryInitializing, setMemoryInitializing] = useState(false);
  const [memoryRegistrationError, setMemoryRegistrationError] = useState(false);
  const memoryAuthenticationRejected = useRef(false);
  const memoryOwnerRef = useRef<{ device: PairedDevice; identity: MemoryIdentity } | null>(null);
  const memoryFlight = useRef<{ device: PairedDevice; promise: Promise<void> } | null>(null);
  const authenticationExpiresAt = useRef(0);
  const [authenticationNotice, setAuthenticationNotice] = useState<'expired' | 'cleanup-unconfirmed' | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [enrollmentBusy, setEnrollmentBusy] = useState(false);
  const [enrollmentError, setEnrollmentError] = useState(false);
  const [automaticEnrollmentPaused, setAutomaticEnrollmentPaused] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const enrollmentFlight = useRef<AbortController | null>(null);
  const deviceRef = useRef<PairedDevice | null>(null);
  const enrolledAt = useRef(0);
  const [activeSession, setActiveSession] = useState<WalklinSession | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const publisherDiagnosticsRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const operationRef = useRef(false);
  const startupRef = useRef<'starting' | 'cancelled' | null>(null);
  const generationRef = useRef(0);
  const sessionRef = useRef<{ session: WalklinSession; token: string } | null>(null);
  const aiRequestRef = useRef(0);
  const aiAbortRef = useRef<AbortController | null>(null);
  const [transcriptionText, setTranscriptionText] = useState('');
  const [transcriptionLanguage, setTranscriptionLanguage] = useState<string | null>(null);
  const [transcriptionMeta, setTranscriptionMeta] = useState<TranscriptionResponse | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptionError, setTranscriptionError] = useState<string | null>(null);
  const [visualAnswer, setVisualAnswer] = useState<AskResponse | null>(null);
  const [askingVisualQuestion, setAskingVisualQuestion] = useState(false);
  const [visualError, setVisualError] = useState<string | null>(null);
  const connectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audio = useLocalAudio({ mountedRef, operationRef, generationRef }, selectedLanguage, speechStatus);
  const { audioPlayer, audioRecorder, recordingBusyRef } = audio;
  const { cancelRecording, pausePlayback } = audio;
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') void getPermission().catch(() => {});
    });
    return () => subscription.remove();
  }, [getPermission]);
  const initializeMemory = useCallback((device: PairedDevice) => {
    if (memoryFlight.current?.device === device) return memoryFlight.current.promise;
    memoryOwnerRef.current = null;
    setMemoryIdentity(null);
    setMemoryInitializing(true);
    setMemoryRegistrationError(false);
    memoryAuthenticationRejected.current = false;
    const flight = { device, promise: Promise.resolve() };
    memoryFlight.current = flight;
    const current = () => mountedRef.current && memoryFlight.current === flight &&
      deviceRef.current === device && !backend?.isSwitching();
    flight.promise = Promise.resolve().then(async () => {
      try {
        if (!current()) return;
        const identity = await getOrRegisterMemoryIdentity(device.access_token, body =>
          registerMemoryIdentity(device.access_token, body.memory_secret, body.memory_owner_id));
        if (!current()) return;
        memoryOwnerRef.current = { device, identity };
        memoryAuthenticationRejected.current = false;
        setMemoryIdentity(identity);
      } catch (error) {
        if (current()) {
          memoryAuthenticationRejected.current = error instanceof ApiError && error.status === 401 && error.code === 'invalid_bearer';
          setMemoryRegistrationError(true);
        }
      } finally {
        if (current()) setMemoryInitializing(false);
        if (memoryFlight.current === flight) memoryFlight.current = null;
      }
    });
    return flight.promise;
  }, [backend]);

  async function retryMemoryRegistration(forceReauthentication = false) {
    const device = deviceRef.current;
    if (!device || backend?.isSwitching()) return;
    const renew = forceReauthentication || memoryAuthenticationRejected.current ||
      authenticationExpired(authenticationExpiresAt.current);
    if (!renew) {
      await initializeMemory(device);
      return;
    }
    // A backend process restart clears its in-memory bearer registry. Re-enroll
    // only after an explicit memory retry/auth rejection, and never replace the
    // secure memory identity. Avoid changing credentials under a live session.
    if (sessionRef.current || operationRef.current) return;
    backend?.clearAuthorization();
    deviceRef.current = null;
    memoryFlight.current = null;
    memoryOwnerRef.current = null;
    authenticationExpiresAt.current = 0;
    memoryAuthenticationRejected.current = false;
    setPairedDevice(null);
    setMemoryIdentity(null);
    setMemoryRegistrationError(false);
    setMemoryInitializing(false);
    setAutomaticEnrollmentPaused(false);
    await enroll();
  }

  async function enroll() {
    if (deviceRef.current || enrollmentFlight.current || backend?.isSwitching() ||
        AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
    const flight = new AbortController();
    enrollmentFlight.current = flight;
    setEnrollmentBusy(true);
    setEnrollmentError(false);
    try {
      const device = await autoEnrollMobile(flight.signal);
      if (!mountedRef.current || flight.signal.aborted) return;
      enrolledAt.current = Date.now();
      authenticationExpiresAt.current = enrolledAt.current + device.expires_in_seconds * 1000;
      deviceRef.current = device;
      setPairedDevice(device);
      void initializeMemory(device);
      setAutomaticEnrollmentPaused(false);
      setAuthenticationNotice(current => current === 'expired' ? null : current);
    } catch {
      if (mountedRef.current && !flight.signal.aborted) setEnrollmentError(true);
    } finally {
      if (enrollmentFlight.current === flight) {
        enrollmentFlight.current = null;
        if (mountedRef.current) setEnrollmentBusy(false);
      }
    }
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') enrollmentFlight.current?.abort();
    });
    return () => { subscription.remove(); enrollmentFlight.current?.abort(); };
  }, []);

  // Release the camera and close the WebRTC connection.
  const cleanupWebRTC = useCallback(() => {
    if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
    connectionTimerRef.current = null;
    publisherDiagnosticsRef.current?.();
    publisherDiagnosticsRef.current = null;
    // Stop every camera or microphone track.
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });

      cameraStreamRef.current = null;
    }
    if (mountedRef.current) setCameraStream(null);

    // Close the connection to the backend.
    if (peerConnectionRef.current) {
      peerConnectionRef.current.onconnectionstatechange = null;
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }

    console.log('Walklin WebRTC resources cleaned up.');
  }, []);

  const invalidateAuthentication = useCallback(() => {
    backend?.clearAuthorization();
    void releaseWakeAudio();
    const cleanupUnconfirmed = sessionRef.current !== null;
    generationRef.current += 1;
    aiRequestRef.current += 1;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    cleanupWebRTC();
    void stopSpeaking();
    pausePlayback();
    void cancelRecording();
    sessionRef.current = null;
    setActiveSession(null);
    setState('inactive');
    const now = Date.now();
    // If the backend rejects a freshly issued bearer, automatic enrollment
    // would repeat the same failure on every authorization poll.
    if (deviceRef.current && now < authenticationExpiresAt.current && now - enrolledAt.current < 10000) {
      setAutomaticEnrollmentPaused(true);
    }
    enrollmentFlight.current?.abort();
    memoryFlight.current = null;
    memoryOwnerRef.current = null;
    memoryAuthenticationRejected.current = false;
    setMemoryIdentity(null);
    setMemoryInitializing(false);
    setMemoryRegistrationError(false);
    deviceRef.current = null;
    setPairedDevice(null);
    authenticationExpiresAt.current = 0;

    setAuthenticationNotice(cleanupUnconfirmed ? 'cleanup-unconfirmed' : 'expired');
  }, [backend, cancelRecording, cleanupWebRTC, pausePlayback]);

  useEffect(() => {
    if (!pairedDevice) return;
    const checkExpiry = () => {
      if (Date.now() >= authenticationExpiresAt.current) invalidateAuthentication();
    };
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') checkExpiry(); });
    const timer = setTimeout(checkExpiry, Math.max(0, authenticationExpiresAt.current - Date.now()));
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [pairedDevice, invalidateAuthentication]);

  const transcribeCurrentRecording = useCallback(async (uri: string, requestSignal?: AbortSignal) => {
    const currentSession = sessionRef.current;
    if (!currentSession || currentSession.session.status !== 'active') {
      throw new Error('Start an active assistant session before transcribing.');
    }
    const requestId = ++aiRequestRef.current;
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setTranscribing(true); setTranscriptionError(null);
    try {
      const result = await transcribeAudio(currentSession.session.session_id, currentSession.token, uri, requestSignal ?? controller.signal);
      if (requestId !== aiRequestRef.current || sessionRef.current !== currentSession || !mountedRef.current) return null;
      setTranscriptionText(result.text); setTranscriptionLanguage(result.language); setTranscriptionMeta(result);
      return result;
    } catch (error) {
      if (requestId !== aiRequestRef.current || !mountedRef.current) return null;
      const message = error instanceof ApiError
        ? (isMemoryAuthorizationError(error) ? 'Historical Memory is unavailable or disabled. Your live session remains active.' : isPhoneAuthFailure(error) ? 'Mobile authentication expired. Pair this phone again.' : `Transcription failed (HTTP ${error.status}).`)
        : error instanceof Error ? error.message : 'Transcription failed. Try recording again.';
      setTranscriptionError(message); throw error;
    } finally {
      if (requestId === aiRequestRef.current && mountedRef.current) setTranscribing(false);
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
    }
  }, []);

  const submitVisualQuestion = useCallback(async (question: string, cloudConsent: boolean, requestSignal?: AbortSignal) => {
    const currentSession = sessionRef.current;
    if (!currentSession || currentSession.session.status !== 'active') throw new Error('Start an active assistant session first.');
    const requestId = ++aiRequestRef.current;
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAskingVisualQuestion(true); setVisualError(null); setVisualAnswer(null);
    try {
      const identity = memoryOwnerRef.current?.device === deviceRef.current ? memoryOwnerRef.current.identity : undefined;
      const result = await askWalklin(currentSession.session.session_id, currentSession.token, question, cloudConsent, requestSignal ?? controller.signal, identity);
      if (requestId !== aiRequestRef.current || sessionRef.current !== currentSession || !mountedRef.current) return null;
      setVisualAnswer(result); return result;
    } catch (error) {
      if (requestId !== aiRequestRef.current || !mountedRef.current) return null;
      const message = error instanceof ApiError
        ? (isMemoryAuthorizationError(error) ? 'Historical Memory is unavailable or disabled. Your live session remains active.' : isPhoneAuthFailure(error) ? 'Mobile authentication expired. Pair this phone again.' : `Visual question failed (HTTP ${error.status}).`)
        : error instanceof Error ? error.message : 'Visual question failed. Try again.';
      setVisualError(message); throw error;
    } finally {
      if (requestId === aiRequestRef.current && mountedRef.current) setAskingVisualQuestion(false);
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
    }
  }, []);

  // Development-only AI probes reuse the already authenticated mobile session.
  // They never create a publisher, session, or alternate authentication path.
  const devSessionRequest = useCallback(async <T,>(request: (sessionId: string, token: string, signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const currentSession = sessionRef.current;
    if (!currentSession || currentSession.session.status !== 'active') {
      throw new Error('Start an active assistant session before running a development AI test.');
    }
    return request(currentSession.session.session_id, currentSession.token, signal);
  }, []);
  const runDevOcr = useCallback((signal?: AbortSignal): Promise<OCRResponse> => devSessionRequest(runOcr, signal), [devSessionRequest]);
  const runDevObjects = useCallback((signal?: AbortSignal): Promise<ObjectsResponse> => devSessionRequest(detectObjects, signal), [devSessionRequest]);

  const cancelAiRequests = useCallback(() => {
    aiRequestRef.current += 1;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    if (mountedRef.current) {
      setTranscribing(false);
      setAskingVisualQuestion(false);
    }
  }, []);
  function ownsActiveCamera(sessionId: string, token: string) {
    const owner = sessionRef.current;
    return mountedRef.current && !operationRef.current && !cameraSwitchLock.current && peerConnectionRef.current?.connectionState === 'connected' &&
      owner?.session.session_id === sessionId && owner.token === token;
  }

  function acknowledgeEndedSession(sessionId: string, token: string, message: string) {
    if (!ownsActiveCamera(sessionId, token)) return;
    generationRef.current += 1;
    sessionRef.current = null;
    cancelAiRequests();
    cleanupWebRTC();
    void stopSpeaking();
    pausePlayback();
    void cancelRecording();
    setActiveSession(null);
    setSessionError(message);
    setState('stopped');
  }

  function readRecognizedText(text: string, language: string) {
    if (!preferencesRef.current.voiceFeedbackEnabled || audioRecorder.isRecording ||
        recordingBusyRef.current || audioPlayer.playing) return;
    if (language === 'en' || language === 'fr') void speak(text, language === 'fr' ? 'french' : 'english', { remember: false });
  }

  // A ref lock prevents duplicate taps before React renders the disabled state.
  async function handleMainPress(mode: 'toggle' | 'wake' | 'stop' = 'toggle') {
    if (backend?.isSwitching() || operationRef.current || (!sessionRef.current && (recordingBusyRef.current || audio.hasPrivateRecording()))) return;
    if ((mode === 'wake' && sessionRef.current) || (mode === 'stop' && !sessionRef.current)) return;
    operationRef.current = true;
    setSessionError(null);
    if (sessionRef.current) {
      void releaseWakeAudio();
      cancelAiRequests();
      setState('stopping');
      cleanupWebRTC();
    }
    const generation = generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;
    const french = selectedLanguage === 'French';
    let session: WalklinSession | null = null;
    try {
      await stopSpeaking();
      pausePlayback();
      await cancelRecording();
      if (!current()) return;
      // Retain a failed-to-end session so Stop retries rather than creating another.
      if (sessionRef.current) {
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
      if (!pairedDevice) return;
      if (Date.now() >= authenticationExpiresAt.current) { invalidateAuthentication(); return; }
      startupRef.current = 'starting';
      if (mode !== 'wake' && !await releaseWakeAudio()) throw new Error('Microphone release pending.');
      if (!current()) return;
      setTranscriptionText(''); setTranscriptionLanguage(null); setTranscriptionMeta(null); setTranscriptionError(null); setVisualAnswer(null); setVisualError(null);
      setState('starting');
      const cameraPermission = permission?.granted ? permission : await requestPermission();
      if (!cameraPermission.granted) { setSessionError(copy[selectedLanguage].cameraDenied); setState('inactive'); return; }
      if (!current()) return;
      const pendingMemory = memoryFlight.current;
      if (pendingMemory?.device === pairedDevice) await pendingMemory.promise;
      if (!current() || deviceRef.current !== pairedDevice || backend?.isSwitching()) return;
      if (Date.now() >= authenticationExpiresAt.current) { invalidateAuthentication(); return; }
      const owner = memoryOwnerRef.current;
      session = await createSession(pairedDevice, french ? 'fr' : 'en',
        owner?.device === pairedDevice ? owner.identity : undefined);
      if (!current()) {
        try { await endSession(session.session_id, pairedDevice.access_token); }
        catch (error) {
          // Backgrounding can win while POST /sessions is still in flight.
          // Retain ownership if its compensating Stop fails; do not create again.
          if (mountedRef.current) {
            sessionRef.current = { session, token: pairedDevice.access_token };
            if (isPhoneAuthFailure(error)) invalidateAuthentication();
            else {
              setActiveSession(session); setState('error');
              setSessionError(errorFeedback(error, preferencesRef.current.selectedLanguage));
            }
          }
        }
        return;
      }
      sessionRef.current = { session, token: pairedDevice.access_token };
      setActiveSession(session);
      const stream = await captureCamera();
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      cameraStreamRef.current = stream;
      setCameraStream(stream);
      const peer = await createPublisherConnection(stream);
      if (!current()) { peer.close(); return; }
      peerConnectionRef.current = peer;
      // Keep test doubles and older development builds compatible when the
      // optional diagnostics export is not present.
      publisherDiagnosticsRef.current = installPublisherDiagnostics?.(peer, stream) ?? null;
      let announced = false;
      const fail = () => {
        if (!current() || peerConnectionRef.current !== peer) return;
        cleanupWebRTC();
        setState('error');
        setSessionError(copy[preferencesRef.current.selectedLanguage].streamInterrupted);
      };
      stream.getTracks().forEach(track => { track.onended = fail; });
      peer.onconnectionstatechange = () => {
        if (!current() || peerConnectionRef.current !== peer) return;
        if (peer.connectionState === 'connected') {
          if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
          connectionTimerRef.current = null;
          setState('active');
          const preferences = preferencesRef.current;
          const announcementFrench = preferences.selectedLanguage === 'French';
          if (mode !== 'wake' && !announced && preferences.voiceFeedbackEnabled && !audioRecorder.isRecording) {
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
      if (isPhoneAuthFailure(error)) {
        invalidateAuthentication();
        return;
      }
      if (session && pairedDevice) {
        try {
          await endSession(session.session_id, pairedDevice.access_token);
          sessionRef.current = null;
        } catch (cleanupError) {
          if (current() && isPhoneAuthFailure(cleanupError)) {
            invalidateAuthentication();
            return;
          }
          // Other failures retain the session for an explicit Stop retry.
        }
      }
      if (!current()) return;
      if (!sessionRef.current) setActiveSession(null);
      setState('error');
      setSessionError(errorFeedback(error, preferencesRef.current.selectedLanguage));
    } finally {
      const cancelled = startupRef.current === 'cancelled';
      startupRef.current = null;
      operationRef.current = false;
      if (cancelled && mountedRef.current) {
        if (sessionRef.current) await handleMainPress('stop');
        else setState('stopped');
      }
    }
  }

  function cancelStartup() {
    if (!startupRef.current) { void handleMainPress('stop'); return; }
    if (startupRef.current !== 'starting') return;
    startupRef.current = 'cancelled';
    generationRef.current += 1;
    cleanupWebRTC();
    void releaseWakeAudio();
    setState('stopping');
  }

  async function unpair() {
    if (operationRef.current || backend?.isSwitching()) return;
    setSignedOut(true);
    enrollmentFlight.current?.abort();
    await handleMainPress('stop');
    const pendingCleanup = sessionRef.current !== null;
    invalidateAuthentication();
    if (!pendingCleanup) setAuthenticationNotice(null);
  }

  useEffect(() => {
    mountedRef.current = true;
    const stopLocal = () => {
      generationRef.current += 1;
      aiRequestRef.current += 1;
      aiAbortRef.current?.abort();
      aiAbortRef.current = null;
      cleanupWebRTC();
      void stopSpeaking();
      pausePlayback();
      void cancelRecording();
      const pending = sessionRef.current;
      if (pending) void endSession(pending.session.session_id, pending.token).then(() => {
        if (sessionRef.current !== pending) return;
        sessionRef.current = null;
        if (mountedRef.current) { setActiveSession(null); setState('stopped'); }
      }).catch(error => {
        if (!mountedRef.current || sessionRef.current !== pending) return;
        if (isPhoneAuthFailure(error)) invalidateAuthentication();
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
  }, [cancelRecording, cleanupWebRTC, pausePlayback, invalidateAuthentication]);

  const [sessionClock, setSessionClock] = useState(() => Date.now());
  useEffect(() => {
    if (!activeSession) return;
    const timer = setInterval(() => setSessionClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeSession]);
  const sessionSeconds = activeSession ? Math.max(0, Math.floor((sessionClock - Date.parse(activeSession.started_at)) / 1000)) : 0;
  async function handleSwitchCamera() {
    const stream = cameraStreamRef.current;
    if (cameraSwitchLock.current || operationRef.current || state !== 'active' || !stream) return;
    cameraSwitchLock.current = true; setCameraSwitching(true);
    const generation = generationRef.current;
    try { await switchCamera(stream); }
    catch { if (mountedRef.current && generation === generationRef.current && cameraStreamRef.current === stream) setSessionError(preferencesRef.current.selectedLanguage === 'French' ? 'Changement de caméra indisponible.' : 'Camera switching unavailable.'); }
    finally { cameraSwitchLock.current = false; if (mountedRef.current) setCameraSwitching(false); }
  }
  function canSwitchBackend() {
    return !sessionRef.current && !cameraStreamRef.current && !operationRef.current &&
      !cameraSwitchLock.current && !recordingBusyRef.current;
  }

  function resetBackendState() {
    invalidateAuthentication();
    setAuthenticationNotice(null);
    setSessionError(null);
    enrollmentFlight.current?.abort();
    setEnrollmentError(false);
    setAutomaticEnrollmentPaused(false);
    setSignedOut(false);
    setTranscriptionText('');
    setTranscriptionLanguage(null);
    setTranscriptionMeta(null);
    setTranscriptionError(null);
    setVisualAnswer(null);
    setVisualError(null);
    cancelAiRequests();
  }
  return { canSwitchBackend, resetBackendState, state, cameraSwitching, handleSwitchCamera, speechStatus, pairedDevice, authenticationNotice, sessionError, enrollmentBusy, enrollmentError, automaticEnrollmentPaused, signedOut, setSignedOut, enroll, activeSession, sessionSeconds,
    permission, requestPermission, handleMainPress, cancelStartup, invalidateAuthentication, unpair, audio,
    transcriptionText, setTranscriptionText, transcriptionLanguage, transcriptionMeta, transcribing, transcriptionError, transcribeCurrentRecording,
    visualAnswer, askingVisualQuestion, visualError, submitVisualQuestion, cancelAiRequests,
    runDevOcr, runDevObjects,
    ownsActiveCamera, acknowledgeEndedSession, readRecognizedText,
    memoryIdentity, memoryInitializing, memoryRegistrationError, retryMemoryRegistration, cameraStream, isStarting: state === 'starting' || state === 'stopping',
    isActive: state === 'active' || (state === 'error' && activeSession !== null) };
}
export type AssistantSession = ReturnType<typeof useAssistantSession>;
