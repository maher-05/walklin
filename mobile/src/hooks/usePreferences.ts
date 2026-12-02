import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setSpeechSpeed, stopSpeaking, type SpeechSpeed } from '../services/speechService';
import type { Language } from '../types/assistant';

const keys = { voice: '@walklin/voiceFeedbackEnabled', speed: '@walklin/speechSpeed', language: '@walklin/language', wake: '@walklin/handsFreeMode', cloud: '@walklin/geminiConsent', proactive: '@walklin/proactiveWarnings' };
export function usePreferences() {
  const [language, setLanguageState] = useState<Language>('English');
  const [voiceFeedbackEnabled, setVoiceState] = useState(true);
  const [speechSpeed, setSpeedState] = useState<SpeechSpeed>('normal');
  const [wakeEnabled, setWakeState] = useState(false);
  const [cloudConsent, setCloudState] = useState(false);
  const [proactiveWarnings, setProactiveState] = useState(true);
  const cloud = useRef(false);
  const getCloudConsent = () => cloud.current;
  const [loaded, setLoaded] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    let alive = true;
    void Promise.all([AsyncStorage.getItem(keys.voice), AsyncStorage.getItem(keys.speed), AsyncStorage.getItem(keys.language), AsyncStorage.getItem(keys.wake), AsyncStorage.getItem(keys.cloud), AsyncStorage.getItem(keys.proactive)]).then(([voice, speed, savedLanguage, wake, savedCloud, savedProactive]) => {
      if (!alive) return;
      cloud.current = savedCloud === 'true';
      setCloudState(cloud.current);
      if (wake !== null) setWakeState(wake === 'true');
      if (savedProactive !== null) setProactiveState(savedProactive === 'true');
      if (voice !== null) setVoiceState(voice === 'true');
      if (speed === 'slow' || speed === 'normal' || speed === 'fast') { setSpeedState(speed); setSpeechSpeed(speed); }
      if (savedLanguage === 'English' || savedLanguage === 'French') setLanguageState(savedLanguage);
    }).catch(() => { if (alive) setSaveFailed(true); }).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, []);
  // Serialize writes so rapid preference changes cannot persist out of order.
  const writer = useRef(Promise.resolve());
  useEffect(() => {
    let alive = true;
    writer.current = writer.current.catch(() => {}).then(async () => {
      if (!loaded || !dirty) return;
      await AsyncStorage.multiSet([[keys.voice, String(voiceFeedbackEnabled)], [keys.speed, speechSpeed], [keys.language, language], [keys.wake, String(wakeEnabled)], [keys.cloud, String(cloudConsent)], [keys.proactive, String(proactiveWarnings)]]);
      if (alive) setSaveFailed(false);
    }).catch(() => { if (alive) setSaveFailed(true); });
    return () => { alive = false; };
  }, [loaded, dirty, language, voiceFeedbackEnabled, speechSpeed, wakeEnabled, cloudConsent, proactiveWarnings, writer]);
  function setLanguage(value: Language) { setDirty(true); setLanguageState(value); void stopSpeaking(); }
  function setVoiceFeedback(value: boolean) { setDirty(true); setVoiceState(value); if (!value) void stopSpeaking(); }
  function setSpeed(value: SpeechSpeed) { setDirty(true); setSpeedState(value); setSpeechSpeed(value); void stopSpeaking(); }
  function setWakeEnabled(value: boolean) { setDirty(true); setWakeState(value); }
  function setProactiveWarnings(value: boolean) { setDirty(true); setProactiveState(value); }
  function setCloudConsent(value: boolean) { cloud.current = value; setDirty(true); setCloudState(value); }
  return { proactiveWarnings, setProactiveWarnings, cloudConsent, getCloudConsent, setCloudConsent, wakeEnabled, setWakeEnabled, language, setLanguage, voiceFeedbackEnabled, setVoiceFeedback, speechSpeed, setSpeed, loaded, saveFailed };
}
