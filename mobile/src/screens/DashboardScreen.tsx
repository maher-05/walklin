import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { router } from 'expo-router';
import { Pressable, type ScrollView, StyleSheet, Text, View } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Heading, Notice, Screen, styles } from '../components/ui';
import AssistantOrb from '../components/AssistantOrb';
import CameraPreview from '../components/CameraPreview';
import CameraAi from '../components/CameraAi';
import LocalTools from '../components/LocalTools';
import DevAiTestPanel from '../components/DevAiTestPanel';
import WakeWordControls from '../components/WakeWordControls';
import copy from '../constants/copy';
import colors from '../constants/colors';

export default function DashboardScreen() {
  const { preferences, assistant: a, health } = useWalklin();
  const t = copy[preferences.language];
  const [toolsOpen, setToolsOpen] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const wakeTop = useRef(0);
  const revealRecording = useCallback(() => {
    scroll.current?.scrollTo({ y: wakeTop.current, animated: true });
  }, []);
  const speaking = a.speechStatus === 'speaking';
  const recording = a.audio.recorderState.isRecording;
  const label = recording ? t.micOn : speaking ? t.speaking : ({ inactive: t.idle, starting: t.starting, active: t.active, stopping: t.stopping, stopped: t.stopped, error: t.error })[a.state];
  const message = recording ? t.recordingHint : ({ inactive: t.idleHint, starting: t.startingHint, active: t.activeHint, stopping: t.stoppingHint, stopped: t.stoppedHint, error: t.errorHint })[a.state];
  const duration = `${Math.floor(a.sessionSeconds / 60).toString().padStart(2, '0')}:${String(a.sessionSeconds % 60).padStart(2, '0')}`;
  return <Screen scrollRef={scroll}>
    <View style={styles.row}>
      <View style={s.brand}><View style={s.monogram}><Text accessible={false} allowFontScaling={false} style={s.mark}>W</Text></View><Text style={s.brandName}>walklin<Text style={{ color: colors.primary }}>.</Text></Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel={a.pairedDevice ? t.paired : t.pairPhone} onPress={() => a.pairedDevice ? router.push('/settings') : a.setPairingModalVisible(true)} style={{ minHeight: 48, justifyContent: 'center' }}>
        <Badge label={a.pairedDevice ? t.paired : t.unpaired} tone={a.pairedDevice ? 'success' : 'warning'} />
      </Pressable>
    </View>
    <Heading eyebrow={t.personal} title={t.welcome} description={t.intro} />
    <Card style={s.hero}>
      <View style={styles.row}><Text style={styles.eyebrow}>{t.assistant.toUpperCase()}</Text><Badge label={a.state === 'active' ? t.cameraOn : t.cameraOff} tone={a.state === 'active' ? 'success' : 'muted'} /></View>
      <AssistantOrb active={a.state === 'active' || a.isStarting || recording} speaking={speaking} error={a.state === 'error'} />
      <View style={s.status} accessibilityLiveRegion="polite"><Text style={[styles.sectionTitle, s.center]}>{label}</Text><Text style={[styles.body, s.center]}>{message}</Text></View>
      <Button label={a.isActive ? (a.state === 'error' ? t.retryStop : t.stop) : a.state === 'stopping' ? t.stopping : a.isStarting ? t.starting : t.start}
        variant={a.isActive ? 'danger' : 'primary'} busy={a.isStarting} disabled={a.audio.recordingBusy}
        onPress={() => { void a.handleMainPress(); }} />
      {a.activeSession && <View style={styles.row}><Text style={styles.body}>{t.duration}</Text><Text style={s.timer}>{duration}</Text></View>}
    </Card>
    {a.authenticationNotice && <Notice error text={`${t.pairExpired}${a.authenticationNotice === 'cleanup-unconfirmed' ? ` ${t.cleanupUnknown}` : ''}`} />}
    {a.sessionError && <Notice error text={a.sessionError} />}
    <View onLayout={event => { wakeTop.current = event.nativeEvent.layout.y; }}>
      <WakeWordControls openRecorder={() => setToolsOpen(true)} revealRecording={revealRecording} />
    </View>
    <CameraPreview />
    {__DEV__ && <DevAiTestPanel />}
    <CameraAi openRecorder={() => setToolsOpen(true)} />
    <View style={styles.row}>
      <View style={s.permission}><Text style={styles.body}>{t.camera}</Text><Badge label={a.permission === null ? t.checking : a.permission.granted ? t.allowed : t.required} tone={a.permission?.granted ? 'success' : 'warning'} /></View>
      <View style={s.permission}><Text style={styles.body}>{t.microphone}</Text><Badge label={a.audio.micPermission === null ? t.checking : a.audio.micPermission ? t.allowed : t.required} tone={a.audio.micPermission ? 'success' : 'warning'} /></View>
    </View>
    <Card>
      <View style={styles.row}><Text style={styles.eyebrow}>{t.connection}</Text><Badge label={health.status === 'checking' ? t.checking : health.status === 'online' ? t.online : t.offline} tone={health.status === 'online' ? 'success' : health.status === 'offline' ? 'danger' : 'muted'} /></View>
      <Text style={styles.body}>{a.pairedDevice ? t.foreground : t.pairingNeeded}</Text>
      {health.status === 'offline' && <Button label={t.retry} variant="secondary" onPress={health.refresh} />}
      {!a.pairedDevice && <Button label={t.pairPhone} variant="secondary" onPress={() => a.setPairingModalVisible(true)} />}
      {a.activeSession && <><View style={styles.row}><Text style={styles.body}>{t.sessionLanguage}</Text><Text style={styles.label}>{a.activeSession.language.toUpperCase()}</Text></View><Text style={styles.body}>{t.sessionId}</Text><Text selectable style={s.sessionId}>{a.activeSession.session_id}</Text></>}
    </Card>
    <View style={{ gap: 16 }}><Text style={styles.eyebrow}>{t.quickAccess}</Text>
      <Card><View style={styles.row}><View style={s.accessIcon}><Text accessible={false} style={s.accessSymbol}>▣</Text></View><Text style={[styles.sectionTitle, { flex: 1 }]}>{t.accessTitle}</Text></View><Text style={styles.body}>{t.accessHint}</Text><Button label={t.manageAccess} variant="secondary" onPress={() => router.push('/dashboards')} /></Card>
      <Button label={t.tools} variant="secondary" onPress={() => setToolsOpen(true)} />
    </View>
    <Text style={s.footer}>{t.footer}</Text>
    <LocalTools visible={toolsOpen} onClose={() => setToolsOpen(false)} />
  </Screen>;
}
const s = StyleSheet.create({
  brand: { flexDirection: 'row', gap: 10, alignItems: 'center' }, monogram: { width: 34, height: 34, borderRadius: 12, backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center' },
  mark: { fontSize: 21, fontWeight: '800', color: colors.background }, brandName: { color: colors.text, fontSize: 25, fontWeight: '700', letterSpacing: -1 },
  hero: { borderRadius: 32, backgroundColor: '#15283A', gap: 20 }, center: { textAlign: 'center' }, status: { gap: 10 },
  timer: { color: colors.primary, fontSize: 25, fontVariant: ['tabular-nums'], fontWeight: '600' },
  permission: { flex: 1, minWidth: 132, backgroundColor: colors.card, borderRadius: 18, padding: 14, gap: 10 },
  sessionId: { color: colors.muted, fontSize: 12, lineHeight: 20 },
  accessIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }, accessSymbol: { color: colors.primary, fontSize: 23 },
  footer: { color: colors.dim, fontSize: 10, letterSpacing: 1.6, textAlign: 'center', paddingVertical: 8 },
});
