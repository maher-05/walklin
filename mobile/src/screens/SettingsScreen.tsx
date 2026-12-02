import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Heading, Notice, Screen, styles } from '../components/ui';
import { getAvailableSpeechVoices, isSpeechActive, reserveSpeech, speak, type SpeechLanguage, type SpeechSpeed, type SpeechVoice } from '../services/speechService';
import copy from '../constants/copy';
import colors from '../constants/colors';
import SessionControl from '../components/SessionControl';
import BackendConnectionSettings from '../components/BackendConnectionSettings';
import MemoryFeatures from '../components/MemoryFeatures';
import ConversationPermissions from '../components/ConversationPermissions';

const SETTINGS_SPEECH_OWNER = Symbol('settings-voice-preview');

export default function SettingsScreen() {
  const { preferences: p, assistant: a } = useWalklin();
  const t = copy[p.language];
  const french = p.language === 'French';
  const cloudLabel = french ? 'Autoriser Gemini' : 'Allow Gemini';
  const wakeLabel = french ? 'Mode mains libres' : 'Hands-Free Mode';
  const { englishVoiceId, frenchVoiceId, setEnglishVoice, setFrenchVoice } = p;
  const [voices, setVoices] = useState<SpeechVoice[]>([]);
  const [voicesBusy, setVoicesBusy] = useState(false);
  const [voicesError, setVoicesError] = useState(false);
  const [openLanguage, setOpenLanguage] = useState<SpeechLanguage | null>(null);
  const refreshVoices = useCallback(async () => {
    setVoicesBusy(true); setVoicesError(false);
    const found = await getAvailableSpeechVoices();
    setVoices(found); setVoicesError(found.length === 0); setVoicesBusy(false);
    if (englishVoiceId && !found.some(voice => voice.identifier === englishVoiceId)) setEnglishVoice(null);
    if (frenchVoiceId && !found.some(voice => voice.identifier === frenchVoiceId)) setFrenchVoice(null);
  }, [englishVoiceId, frenchVoiceId, setEnglishVoice, setFrenchVoice]);
  useFocusEffect(useCallback(() => { void refreshVoices(); }, [refreshVoices]));
  const languageVoices = (language: SpeechLanguage) => {
    const seen = new Set<string>();
    return voices
      .filter(voice => voice.language.toLowerCase().startsWith(language === 'french' ? 'fr' : 'en'))
      .filter(voice => { if (seen.has(voice.identifier)) return false; seen.add(voice.identifier); return true; })
      .sort((left, right) => {
        const rank = (voice: SpeechVoice) => {
          const details = voice as SpeechVoice & { requiresNetwork?: boolean; localService?: boolean };
          if (details.localService === true || details.requiresNetwork === false) return 0;
          if (details.requiresNetwork === true || details.localService === false) return 2;
          return 1;
        };
        return rank(left) - rank(right) || left.language.localeCompare(right.language) || left.name.localeCompare(right.name);
      });
  };
  const voiceDetails = (voice: SpeechVoice) => {
    const details = voice as SpeechVoice & { requiresNetwork?: boolean; localService?: boolean };
    if (details.localService === true || details.requiresNetwork === false) return t.voiceOffline;
    if (details.requiresNetwork === true || details.localService === false) return t.voiceNetwork;
    return voice.quality;
  };
  const voiceLabel = (language: SpeechLanguage, selected: string | null) => {
    const voice = languageVoices(language).find(item => item.identifier === selected);
    return voice ? `${voice.language} — ${voice.name}` : t.voiceAuto;
  };
  const previewVoice = (language: SpeechLanguage) => {
    if (!p.voiceFeedbackEnabled || a.audio.hasActiveAudio() || isSpeechActive()) return;
    const release = reserveSpeech(SETTINGS_SPEECH_OWNER);
    if (!release) return;
    void speak(language === 'french' ? 'Bonjour ! Je suis Walklin, votre assistant visuel.' : 'Hello! I am Walklin, your visual assistant.', language, { owner: SETTINGS_SPEECH_OWNER, onComplete: () => release() });
  };
  const voiceSelector = (language: SpeechLanguage, selected: string | null, setSelected: (value: string | null) => void) => {
    const available = languageVoices(language);
    return <View style={{ gap: 8 }}>
      <Text style={styles.label}>{language === 'french' ? 'Voix française' : 'English voice'}</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: openLanguage === language }} onPress={() => setOpenLanguage(language)} style={[styles.button, styles.secondary, { alignItems: 'flex-start' }]}>
        <Text style={[styles.label, { flex: 1 }]} numberOfLines={2}>{voiceLabel(language, selected)}</Text><Text style={styles.label}>⌄</Text>
      </Pressable>
      {available.length === 0 && !voicesBusy && <Text style={styles.body}>{t.voiceNone}</Text>}
      <Modal visible={openLanguage === language} transparent animationType="slide" onRequestClose={() => setOpenLanguage(null)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000099' }}>
          <View style={{ maxHeight: '82%', backgroundColor: colors.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, gap: 12 }}>
            <View style={styles.row}><Text accessibilityRole="header" style={[styles.sectionTitle, { flex: 1 }]}>{language === 'french' ? 'Voix française' : 'English voice'}</Text><Pressable accessibilityRole="button" accessibilityLabel={t.close} onPress={() => setOpenLanguage(null)}><Text style={styles.label}>×</Text></Pressable></View>
            <ScrollView nestedScrollEnabled contentContainerStyle={{ gap: 8 }}>
              <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected === null }} onPress={() => { setSelected(null); setOpenLanguage(null); }} style={[styles.button, styles.secondary, selected === null && { borderColor: colors.primary }]}><Text style={[styles.label, { flex: 1 }]}>{t.voiceAuto}</Text></Pressable>
              {available.map(voice => <Pressable key={voice.identifier} accessibilityRole="radio" accessibilityState={{ checked: selected === voice.identifier }} onPress={() => { setSelected(voice.identifier); setOpenLanguage(null); }} style={[styles.button, styles.secondary, { alignItems: 'flex-start' }, selected === voice.identifier && { borderColor: colors.primary }]}>
                <View style={{ flex: 1, minWidth: 0 }}><Text style={styles.label} numberOfLines={2}>{voice.language} — {voice.name}</Text><Text style={styles.body} numberOfLines={2}>{voiceDetails(voice)}</Text></View>
              </Pressable>)}
              {available.length === 0 && <Text style={styles.body}>{t.voiceNone}</Text>}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>;
  };
  return <Screen>
    <Heading eyebrow={t.preferences} title={t.settings} description={t.settingsIntro} />
    <SessionControl />
    <BackendConnectionSettings />
    <MemoryFeatures />
    <Card>
      {a.pairedDevice
        ? <ConversationPermissions token={a.pairedDevice.access_token} french={french} activeSessionId={a.activeSession?.session_id} onAuthLost={a.invalidateAuthentication} />
        : <>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{french ? 'Chat dashboard en direct' : 'Live Dashboard Chat'}</Text>
          <Text style={styles.body}>{french ? 'Appairez ce téléphone pour gérer les autorisations du dashboard.' : 'Pair this phone to manage dashboard permissions.'}</Text>
        </>}
    </Card>
    {p.saveFailed && <Notice text={t.saveError} error />}
    <Card><Text style={styles.sectionTitle}>{t.language}</Text><Text style={styles.body}>{t.languageHint}</Text>
      <View accessibilityRole="radiogroup" style={{ gap: 10 }}>{(['English', 'French'] as const).map(language => <Pressable key={language} accessibilityRole="radio" accessibilityState={{ checked: p.language === language }}
        onPress={() => p.setLanguage(language)} style={[styles.button, styles.secondary, p.language === language && { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}>
        <Text style={styles.label}>{language === 'English' ? 'English' : 'Français'}</Text>
      </Pressable>)}</View>
    </Card>
    <Card><View style={styles.row}><Text style={[styles.sectionTitle, { flex: 1 }]}>{t.voice}</Text><Switch accessibilityLabel={t.voice} value={p.voiceFeedbackEnabled} onValueChange={p.setVoiceFeedback} trackColor={{ false: colors.border, true: colors.primarySoft }} thumbColor={p.voiceFeedbackEnabled ? colors.primary : colors.muted} /></View><Text style={styles.body}>{t.voiceHint}</Text>
      <Text style={styles.label}>{t.speed}</Text><View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{(['slow', 'normal', 'fast'] as SpeechSpeed[]).map(speed => <Pressable key={speed} accessibilityRole="radio" accessibilityState={{ checked: speed === p.speechSpeed }} onPress={() => p.setSpeed(speed)} style={[styles.button, styles.secondary, { flex: 1, minWidth: 90 }, speed === p.speechSpeed && { borderColor: colors.primary }]}><Text style={styles.label}>{t[speed]}</Text></Pressable>)}</View>
      {voicesBusy && <Text style={styles.body}>{t.voiceLoading}</Text>}
      {voicesError && <Notice text={t.voiceUnavailable} />}
      {voiceSelector('english', englishVoiceId, setEnglishVoice)}
      {voiceSelector('french', frenchVoiceId, setFrenchVoice)}
      <Button label={t.voicePreview} variant="secondary" disabled={!p.voiceFeedbackEnabled || a.audio.hasActiveAudio() || isSpeechActive()} onPress={() => previewVoice(french ? 'french' : 'english')} />
      <Button label={t.voiceRefresh} variant="secondary" busy={voicesBusy} disabled={voicesBusy || a.audio.hasActiveAudio() || isSpeechActive()} onPress={() => { void refreshVoices(); }} />
      <Button label={t.testVoice} variant="secondary" disabled={a.audio.hasActiveAudio() || isSpeechActive()} onPress={() => { previewVoice(french ? 'french' : 'english'); }} />
      {(a.speechStatus === 'error' || a.speechStatus === 'unavailable') && <Notice text={t.voiceUnavailable} />}
    </Card>
    <Card><Text style={styles.eyebrow}>{t.permissions}</Text><View style={styles.row}><Text style={styles.label}>{t.camera}</Text><Badge label={a.permission === null ? t.checking : a.permission.granted ? t.allowed : t.required} tone={a.permission?.granted ? 'success' : 'warning'} /></View><View style={styles.row}><Text style={styles.label}>{t.microphone}</Text><Badge label={a.audio.micPermission === null ? t.checking : a.audio.micPermission ? t.allowed : t.required} tone={a.audio.micPermission ? 'success' : 'warning'} /></View><Text style={styles.body}>{t.permissionHint}</Text>
      <Button label={t.openSettings} variant="secondary" onPress={() => { void Linking.openSettings().catch(() => {}); }} />
    </Card>
    <Card>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t.privacy}</Text>
      <View style={styles.row}><Text style={[styles.label, { flex: 1 }]}>{wakeLabel}</Text>
        <Switch accessibilityLabel={wakeLabel} value={p.wakeEnabled} disabled={!p.loaded} onValueChange={p.setWakeEnabled} />
      </View>
      <Text style={styles.body}>{french ? "L'\u00e9coute Hey Walklin fonctionne uniquement pendant une session assistant active avec le mode mains libres activ\u00e9." : 'Hey Walklin listening runs only during an active assistant session with Hands-Free Mode enabled.'}</Text>
      <Button label={t.manageAccess} variant="secondary" onPress={() => router.push('/dashboards')} />
      <View style={styles.row}><Text style={[styles.label, { flex: 1 }]}>{french ? 'Avertissements automatiques' : 'Proactive warnings'}</Text>
        <Switch accessibilityLabel={french ? 'Avertissements automatiques' : 'Proactive warnings'} value={p.proactiveWarnings} disabled={!p.loaded} onValueChange={p.setProactiveWarnings} />
      </View>
      <Text style={styles.body}>{french ? 'Pendant une session, Walklin annonce les obstacles possibles d\u00e9tect\u00e9s devant vous. Ce n\u2019est pas une aide \u00e0 la s\u00e9curit\u00e9 : gardez votre canne ou votre chien guide.' : 'During a session, Walklin announces possible obstacles it detects in front of you. This is not a safety aid: keep using your cane or guide dog.'}</Text>
      <View style={styles.row}><Text style={[styles.label, { flex: 1 }]}>{cloudLabel}</Text>
        <Switch accessibilityLabel={cloudLabel} accessibilityHint={french ? 'Envoie les images et les questions \u00e0 Gemini.' : 'Allows camera images and questions to be sent to Gemini.'}
          value={p.cloudConsent} disabled={!p.loaded} onValueChange={p.setCloudConsent} />
      </View>
      <Text style={styles.body}>{french ? 'Autorise l\u2019envoi des images de la cam\u00e9ra et des questions \u00e0 Gemini.' : 'Allows camera images and questions to be sent to Gemini.'}</Text>
      {a.pairedDevice && <Button label={french ? 'Déconnecter ce téléphone' : 'Disconnect this phone'} variant="danger" busy={a.isStarting}
        onPress={() => { void a.unpair(); }} />}
    </Card>
  </Screen>;
}
