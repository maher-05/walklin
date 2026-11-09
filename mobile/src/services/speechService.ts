
import * as Speech from 'expo-speech';

export type SpeechLanguage = 'english' | 'french';
export type SpeechSpeed = 'slow' | 'normal' | 'fast';

export const SPEECH_RATES: Record<SpeechSpeed, number> = {
  slow: 0.7,
  normal: 0.9,
  fast: 1.2,
};

// French voice confirmed available on your Samsung phone.
const FRENCH_VOICE = 'fr-fr-x-frc-local';

let currentSpeechSpeed: SpeechSpeed = 'normal';

export function setSpeechSpeed(speed: SpeechSpeed): void {
  currentSpeechSpeed = speed;
}

export async function speak(
  message: string,
  language: SpeechLanguage = 'english'
): Promise<void> {
  if (!message.trim()) {
    return;
  }

  try {
    // Stop previous speech to avoid overlapping announcements.
    await Speech.stop();

    const isFrench = language === 'french';

    Speech.speak(message, {
      language: isFrench ? 'fr-FR' : 'en-US',

      // Explicitly select the French voice.
      voice: isFrench ? FRENCH_VOICE : undefined,

      pitch: 1.0,
      rate: SPEECH_RATES[currentSpeechSpeed],
    });
  } catch (error) {
    console.error('Text-to-Speech error:', error);
  }
}

export async function stopSpeaking(): Promise<void> {
  try {
    await Speech.stop();
  } catch (error) {
    console.error('Could not stop speech:', error);
  }
}

// Temporary diagnostic function.
// Can be removed after French pronunciation works correctly.
export async function checkFrenchVoices(): Promise<void> {
  try {
    const voices = await Speech.getAvailableVoicesAsync();

    const frenchVoices = voices.filter((voice) =>
      voice.language.toLowerCase().startsWith('fr')
    );

    console.log('AVAILABLE FRENCH VOICES:', frenchVoices);
  } catch (error) {
    console.error('Could not check French voices:', error);
  }
}
