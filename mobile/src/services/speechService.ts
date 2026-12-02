import * as Speech from 'expo-speech';
import type { Voice } from 'expo-speech';
import { releaseWakeAudio } from './wakeAudioGuard';

export type SpeechLanguage = 'english' | 'french';
export type SpeechSpeed = 'slow' | 'normal' | 'fast';
export type SpeechStatus = 'idle' | 'speaking' | 'unavailable' | 'error';
export type SpeechIssue = 'busy' | 'voice_unavailable' | 'audio_busy' | 'tts_error' | 'cancelled' | 'timeout';
export const SPEECH_RATES: Record<SpeechSpeed, number> = { slow: 0.7, normal: 0.9, fast: 1.2 };
let speed: SpeechSpeed = 'normal';
const selectedVoices: Record<SpeechLanguage, string | null> = { english: null, french: null };
let generation = 0;
let speechActive = false;
let lastSpeechIssue: SpeechIssue | null = null;
let completePlayback: ((played: boolean) => void) | undefined;
export function isSpeechActive() { return speechActive; }
export function getSpeechIssue(): SpeechIssue | null { return lastSpeechIssue; }
let lastSpeech: { message: string; language: SpeechLanguage } | null = null;
export function clearSpeechReplay() { lastSpeech = null; }
export async function replayLastSpeech(): Promise<void> { if (lastSpeech) await speak(lastSpeech.message, lastSpeech.language); }
const listeners = new Set<(status: SpeechStatus) => void>();
const publish = (status: SpeechStatus) => listeners.forEach(listener => listener(status));
function reportSpeechIssue(issue: SpeechIssue | null): void {
  if (issue && typeof __DEV__ !== 'undefined' && __DEV__) console.debug(`[Walklin speech] ${issue}`);
}
export function subscribeSpeech(listener: (status: SpeechStatus) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setSpeechSpeed(value: SpeechSpeed): void { speed = value; }
export type SpeechVoice = Voice;
export async function getAvailableSpeechVoices(): Promise<SpeechVoice[]> {
  try {
    const voices = await Speech.getAvailableVoicesAsync();
    return voices.filter(voice => typeof voice?.identifier === 'string' && typeof voice?.language === 'string');
  } catch {
    return [];
  }
}
export function setSpeechVoice(language: SpeechLanguage, identifier: string | null): void {
  selectedVoices[language] = identifier;
}
export function getSpeechVoice(language: SpeechLanguage): string | null {
  return selectedVoices[language];
}
/** Frontend text only; no answer or API schema. Stay below the native input limit. */
export function speechChunks(message: string, limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 2) throw new Error('Invalid speech text limit.');
  const chunks: string[] = [];
  let remaining = message.trim();
  while (remaining.length > limit) {
    let end = remaining.lastIndexOf(' ', limit);
    if (end <= 0) end = limit;
    // Never split a UTF-16 surrogate pair between native speech calls.
    if (end === limit && /[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
    chunks.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}
let speechOwner: symbol | null = null;
export function reserveSpeech(owner: symbol) {
  if (speechOwner || speechActive) return null;
  speechOwner = owner;
  return () => { if (speechOwner === owner) speechOwner = null; };
}

type SpeechOptions = { remember?: boolean; signal?: AbortSignal; onComplete?: (played: boolean) => void; owner?: symbol };

export async function speak(message: string, language: SpeechLanguage = 'english',
  { remember = true, signal, onComplete, owner }: SpeechOptions = {}): Promise<void> {
  if (speechOwner && speechOwner !== owner) { lastSpeechIssue = 'busy'; onComplete?.(false); return; }
  if (!message.trim() || signal?.aborted) { lastSpeechIssue = 'cancelled'; onComplete?.(false); return; }
  const attempt = ++generation;
  speechActive = true;
  completePlayback?.(false);
  const abort = () => { if (attempt === generation) void stopSpeaking(); };
  completePlayback = played => {
    signal?.removeEventListener('abort', abort);
    onComplete?.(played);
  };
  signal?.addEventListener('abort', abort, { once: true });
  const finish = (status: SpeechStatus, played = false, issue: SpeechIssue | null = null) => {
    if (attempt !== generation) return;
    ++generation;
    speechActive = false;
    lastSpeechIssue = played ? null : issue;
    reportSpeechIssue(lastSpeechIssue);
    const complete = completePlayback;
    completePlayback = undefined;
    publish(status);
    complete?.(played);
  };
  try {
    if (!await releaseWakeAudio()) { finish('error', false, 'audio_busy'); return; }
    if (attempt !== generation) return;
    await Speech.stop();
    if (attempt !== generation) return;
    const code = language === 'french' ? 'fr' : 'en';
    const voices = await getAvailableSpeechVoices();
    if (attempt !== generation) return;
    let languageVoices = voices.filter(item => item.language.toLowerCase().startsWith(code));
    if (languageVoices.length === 0) {
      await new Promise(resolve => setTimeout(resolve, 150));
      const retryVoices = await getAvailableSpeechVoices();
      languageVoices = retryVoices.filter(item => item.language.toLowerCase().startsWith(code));
    }
    const preferred = selectedVoices[language];
    const voice = (preferred ? languageVoices.find(item => item.identifier === preferred) : undefined) ?? languageVoices[0];
    if (!voice) { finish('unavailable', false, 'voice_unavailable'); return; }
    if (remember) lastSpeech = { message, language };
    const nativeLimit = Speech.maxSpeechInputLength;
    const chunks = speechChunks(message, Number.isFinite(nativeLimit) && nativeLimit >= 2 ? Math.min(4000, nativeLimit) : 4000);
    const rate = SPEECH_RATES[speed];
    const say = (index: number) => {
      if (attempt !== generation) return;
      try {
        Speech.speak(chunks[index], {
          language: voice.language, voice: voice.identifier, pitch: 1, rate,
          onStart: () => { if (attempt === generation) publish('speaking'); },
          onDone: () => {
            if (attempt !== generation) return;
            if (index + 1 < chunks.length) say(index + 1);
            else finish('idle', true);
          },
          onStopped: () => finish('idle', false, 'cancelled'),
          onError: () => finish('error', false, 'tts_error'),
        });
      } catch { finish('error', false, 'tts_error'); }
    };
    say(0);
  } catch { finish('error', false, 'tts_error'); }
}
export async function stopSpeaking(): Promise<boolean> {
  const attempt = ++generation;
  try {
    await Speech.stop();
    if (attempt === generation) {
      speechActive = false;
      lastSpeechIssue = 'cancelled';
      publish('idle');
    }
    return attempt === generation;
  } catch {
    if (attempt === generation) { lastSpeechIssue = 'tts_error'; publish('error'); }
    return false;
  } finally {
    if (attempt === generation) {
      const complete = completePlayback;
      completePlayback = undefined;
      complete?.(false);
    }
  }
}

export function speakToCompletion(message: string, language: SpeechLanguage, signal: AbortSignal, owner?: symbol): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(false); return; }
    const playback = new AbortController();
    const abort = () => playback.abort();
    const complete = (played: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(played);
    };
    const timer = setTimeout(() => {
      abort();
      lastSpeechIssue = 'timeout';
      // The coordinator can report the timeout, but speechActive still blocks
      // rearming until native playback stops.
      complete(false);
    }, 60000);
    signal.addEventListener('abort', abort, { once: true });
    void speak(message, language, { remember: false, signal: playback.signal, onComplete: complete, owner });
  });
}
