import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { getProactiveAlerts, nextAlertToSpeak, PROACTIVE_POLL_MS, type ProactiveAlert } from '../services/proactiveAlerts';
import { isSpeechActive, speak } from '../services/speechService';
import { userQuestionActive, type WalklinSession } from '../services/walklinApi';
import type { Language } from '../types/assistant';

/**
 * Bonus feature: warnings without being asked.
 * While a session is active and the user has Proactive Warnings on, poll the
 * backend and speak new obstacle warnings. A warning never interrupts speech
 * that is already playing, and nothing is spoken while the microphone is busy
 * or while the user's own question is being answered (plus a short quiet gap).
 */
const QUIET_AFTER_QUESTION_MS = 3000;

export function useProactiveAlerts(session: WalklinSession | null, token: string | undefined, language: Language,
  enabled: boolean, audioBusy: () => boolean) {
  const [lastAlert, setLastAlert] = useState<ProactiveAlert | null>(null);
  const settings = useRef({ language, audioBusy });
  useEffect(() => { settings.current = { language, audioBusy }; }, [language, audioBusy]);

  const sessionId = session?.status === 'active' ? session.session_id : undefined;
  useEffect(() => {
    if (!enabled || !sessionId || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = 0;
    async function poll() {
      try {
        if (AppState.currentState === 'active') {
          const result = await getProactiveAlerts(sessionId as string, token as string, cursor, controller.signal);
          if (controller.signal.aborted) return;
          const next = nextAlertToSpeak(result.alerts, cursor);
          if (result.alerts.length) cursor = Math.max(cursor, ...result.alerts.map(item => item.alert_id));
          if (next) {
            setLastAlert(next);
            const { language: current, audioBusy: busy } = settings.current;
            if (!busy() && !isSpeechActive() && !userQuestionActive(QUIET_AFTER_QUESTION_MS)) {
              void speak(next.text, current === 'French' ? 'french' : 'english', { remember: false, signal: controller.signal });
            }
          }
        }
      } catch {
        // Warnings are best effort; a failed poll must never disturb the session.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => { void poll(); }, PROACTIVE_POLL_MS);
      }
    }
    void poll();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [enabled, sessionId, token]);

  return { lastAlert };
}
