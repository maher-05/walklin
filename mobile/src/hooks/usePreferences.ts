import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setSpeechSpeed, setSpeechVoice, stopSpeaking, type SpeechSpeed, type SpeechLanguage } from '../services/speechService';
import type { Language } from '../types/assistant';

const keys = { voice: '@walklin/voiceFeedbackEnabled', speed: '@walklin/speechSpeed', language: '@walklin/language', wake: '@walklin/handsFreeMode', cloud: '@walklin/geminiConsent', proactive: '@walklin/proactiveWarnings', englishVoice: '@walklin/englishVoice', frenchVoice: '@walklin/frenchVoice' };
function applySpeechVoice(language: SpeechLanguage, identifier: string | null): void {
  if (typeof setSpeechVoice === 'function') setSpeechVoice(language, identifier);
}
export function usePreferences() {
  const [language, setLanguageState] = useState<Language>('English');
  const [voiceFeedbackEnabled, setVoiceState] = useState(true);
  const [speechSpeed, setSpeedState] = useState<SpeechSpeed>('normal');
  const [englishVoiceId, setEnglishVoiceState] = useState<string | null>(null);
  const [frenchVoiceId, setFrenchVoiceState] = useState<string | null>(null);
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
    void Promise.all([AsyncStorage.getItem(keys.voice), AsyncStorage.getItem(keys.speed), AsyncStorage.getItem(keys.language), AsyncStorage.getItem(keys.wake), AsyncStorage.getItem(keys.cloud), AsyncStorage.getItem(keys.proactive), AsyncStorage.getItem(keys.englishVoice), AsyncStorage.getItem(keys.frenchVoice)]).then(([voice, speed, savedLanguage, wake, savedCloud, savedProactive, savedEnglishVoice, savedFrenchVoice]) => {
      if (!alive) return;
      cloud.current = savedCloud === 'true';
      setCloudState(cloud.current);
      if (wake !== null) setWakeState(wake === 'true');
      if (savedProactive !== null) setProactiveState(savedProactive === 'true');
      if (voice !== null) setVoiceState(voice === 'true');
      const english = savedEnglishVoice || null;
      const french = savedFrenchVoice || null;
      setEnglishVoiceState(english); setFrenchVoiceState(french);
      applySpeechVoice('english', english); applySpeechVoice('french', french);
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
      await AsyncStorage.multiSet([[keys.voice, String(voiceFeedbackEnabled)], [keys.speed, speechSpeed], [keys.language, language], [keys.wake, String(wakeEnabled)], [keys.cloud, String(cloudConsent)], [keys.proactive, String(proactiveWarnings)], [keys.englishVoice, englishVoiceId ?? ''], [keys.frenchVoice, frenchVoiceId ?? '']]);
      if (alive) setSaveFailed(false);
    }).catch(() => { if (alive) setSaveFailed(true); });
    return () => { alive = false; };
  }, [loaded, dirty, language, voiceFeedbackEnabled, speechSpeed, wakeEnabled, cloudConsent, proactiveWarnings, englishVoiceId, frenchVoiceId, writer]);
  function setLanguage(value: Language) { setDirty(true); setLanguageState(value); void stopSpeaking(); }
  function setVoiceFeedback(value: boolean) { setDirty(true); setVoiceState(value); if (!value) void stopSpeaking(); }
  function setSpeed(value: SpeechSpeed) { setDirty(true); setSpeedState(value); setSpeechSpeed(value); void stopSpeaking(); }
  const setVoice = useCallback((language: SpeechLanguage, value: string | null) => {
    setDirty(true); applySpeechVoice(language, value);
    if (language === 'english') setEnglishVoiceState(value); else setFrenchVoiceState(value);
    void stopSpeaking();
  }, []);
  const setEnglishVoice = useCallback((value: string | null) => setVoice('english', value), [setVoice]);
  const setFrenchVoice = useCallback((value: string | null) => setVoice('french', value), [setVoice]);
  function setWakeEnabled(value: boolean) { setDirty(true); setWakeState(value); }
  function setProactiveWarnings(value: boolean) { setDirty(true); setProactiveState(value); }
  function setCloudConsent(value: boolean) { cloud.current = value; setDirty(true); setCloudState(value); }
  return { proactiveWarnings, setProactiveWarnings, cloudConsent, getCloudConsent, setCloudConsent, wakeEnabled, setWakeEnabled, language, setLanguage, voiceFeedbackEnabled, setVoiceFeedback, speechSpeed, setSpeed, englishVoiceId, frenchVoiceId, setEnglishVoice, setFrenchVoice, loaded, saveFailed };
}
