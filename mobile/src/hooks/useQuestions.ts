import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import copy from '../constants/copy';
import type { Language } from '../types/assistant';
import { speak } from '../services/speechService';

export type SavedQuestion = { id: string; text: string; createdAt: string };
const key = '@walklin/questionHistory';
export function useQuestions(language: Language, voiceFeedbackEnabled = false) {
  const [items, setItems] = useState<SavedQuestion[]>([]);
  const [text, setText] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'saved' | 'storageError' | null>(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  const preferences = useRef({ language, voiceFeedbackEnabled });
  useEffect(() => { preferences.current = { language, voiceFeedbackEnabled }; }, [language, voiceFeedbackEnabled]);
  useEffect(() => {
    let alive = true;
    mounted.current = true;
    void AsyncStorage.getItem(key).then(value => {
      if (!value || !alive) return;
      const data: unknown = JSON.parse(value);
      if (Array.isArray(data)) setItems(data.filter((item): item is SavedQuestion => item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.createdAt === 'string'));
    }).catch(() => { if (alive) setMessage('storageError'); }).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; mounted.current = false; };
  }, []);
  async function save() {
    if (!text.trim() || !loaded || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    const now = new Date();
    const next = [...items, { id: `${now.getTime()}-${Math.random().toString(36).slice(2)}`, text: text.trim(), createdAt: now.toISOString() }];
    try {
      await AsyncStorage.setItem(key, JSON.stringify(next));
      if (mounted.current) {
        setItems(next); setText(''); setMessage('saved');
        const p = preferences.current;
        if (p.voiceFeedbackEnabled) void speak(copy[p.language].saved, p.language === 'French' ? 'french' : 'english');
      }
    }
    catch { if (mounted.current) setMessage('storageError'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  function clear() {
    const t = copy[language];
    Alert.alert(t.clearTitle, t.clearHint, [{ text: t.cancel, style: 'cancel' }, { text: t.clearQuestions, style: 'destructive', onPress: () => {
      if (lock.current || !mounted.current) return;
      lock.current = true; setBusy(true);
      void AsyncStorage.removeItem(key).then(() => { if (mounted.current) { setItems([]); setMessage(null); } }).catch(() => { if (mounted.current) setMessage('storageError'); }).finally(() => { lock.current = false; if (mounted.current) setBusy(false); });
    } }]);
  }
  return { items, text, setText, loaded, busy, message, save, clear };
}
