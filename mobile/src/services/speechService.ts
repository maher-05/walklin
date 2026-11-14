import * as Speech from 'expo-speech';

export type SpeechLanguage = 'english' | 'french';
export type SpeechSpeed = 'slow' | 'normal' | 'fast';
export type SpeechStatus = 'idle' | 'speaking' | 'unavailable' | 'error';
export const SPEECH_RATES: Record<SpeechSpeed, number> = { slow: 0.7, normal: 0.9, fast: 1.2 };
let speed: SpeechSpeed = 'normal';
let generation = 0;
let lastSpeech: { message: string; language: SpeechLanguage } | null = null;
export async function replayLastSpeech(): Promise<void> { if (lastSpeech) await speak(lastSpeech.message, lastSpeech.language); }
const listeners = new Set<(status: SpeechStatus) => void>();
const publish = (status: SpeechStatus) => listeners.forEach(listener => listener(status));
export function subscribeSpeech(listener: (status: SpeechStatus) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setSpeechSpeed(value: SpeechSpeed): void { speed = value; }
export async function speak(message: string, language: SpeechLanguage = 'english'): Promise<void> {
  if (!message.trim()) return;
  const attempt = ++generation;
  try {
    await Speech.stop();
    const code = language === 'french' ? 'fr' : 'en';
    const voices = await Speech.getAvailableVoicesAsync();
    if (attempt !== generation) return;
    const voice = voices.find(item => item.language.toLowerCase().startsWith(code));
    if (!voice) { publish('unavailable'); return; }
    lastSpeech = { message, language };
    Speech.speak(message, {
      language: voice.language, voice: voice.identifier, pitch: 1, rate: SPEECH_RATES[speed],
      onStart: () => { if (attempt === generation) publish('speaking'); },
      onDone: () => { if (attempt === generation) publish('idle'); },
      onStopped: () => { if (attempt === generation) publish('idle'); },
      onError: () => { if (attempt === generation) publish('error'); },
    });
  } catch { if (attempt === generation) publish('error'); }
}
export async function stopSpeaking(): Promise<void> {
  ++generation;
  try { await Speech.stop(); publish('idle'); } catch { publish('error'); }
}
