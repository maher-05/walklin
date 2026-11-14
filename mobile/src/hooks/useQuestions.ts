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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'saved' | 'storageError' | null>(null);
  const lock = useRef(false);
  const readable = useRef(false);
  const mounted = useRef(true);
  const preferences = useRef({ language, voiceFeedbackEnabled });
  useEffect(() => { preferences.current = { language, voiceFeedbackEnabled }; }, [language, voiceFeedbackEnabled]);
  useEffect(() => {
    let alive = true;
    mounted.current = true;
    void AsyncStorage.getItem(key).then(value => {
      if (!alive) return;
      if (!value) { readable.current = true; return; }
      const data: unknown = JSON.parse(value);
      if (!Array.isArray(data)) throw new Error('Invalid local history');
      readable.current = true;
      setItems(data.filter((item): item is SavedQuestion => item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.createdAt === 'string'));
    }).catch(() => { if (alive) setMessage('storageError'); }).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; mounted.current = false; };
  }, []);
  async function save() {
    if (!text.trim() || !loaded || !readable.current || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    const now = new Date();
    const added = { id: `${now.getTime()}-${Math.random().toString(36).slice(2)}`, text: text.trim(), createdAt: now.toISOString() };
    const next = editingId ? items.map(item => item.id === editingId ? { ...item, text: text.trim() } : item) : [...items, added];
    try {
      await AsyncStorage.setItem(key, JSON.stringify(next));
      if (mounted.current) {
        setItems(next); setText(''); setEditingId(null); setMessage('saved');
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
      if (lock.current || !readable.current || !mounted.current) return;
      lock.current = true; setBusy(true);
      void AsyncStorage.removeItem(key).then(() => { if (mounted.current) { setItems([]); setEditingId(null); setText(''); setMessage(null); } }).catch(() => { if (mounted.current) setMessage('storageError'); }).finally(() => { lock.current = false; if (mounted.current) setBusy(false); });
    } }]);
  }
  function edit(item: SavedQuestion) { if (!lock.current) { setEditingId(item.id); setText(item.text); } }
  function cancelEdit() { if (!lock.current) { setEditingId(null); setText(''); } }
  async function remove(id: string) {
    if (!loaded || !readable.current || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    const next = items.filter(item => item.id !== id);
    try { await AsyncStorage.setItem(key, JSON.stringify(next)); if (mounted.current) { setItems(next); if (editingId === id) { setEditingId(null); setText(''); } } }
    catch { if (mounted.current) setMessage('storageError'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  return { items, text, setText, loaded, busy, message, save, clear, editingId, edit, cancelEdit, remove };
}
