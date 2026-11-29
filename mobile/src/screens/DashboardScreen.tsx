import DashboardRequests from '../components/DashboardRequests';
import { useState } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Notice, Screen, styles } from '../components/ui';
import CameraPreview from '../components/CameraPreview';
import CameraAi from '../components/CameraAi';
import LocalTools from '../components/LocalTools';
import DevAiTestPanel from '../components/DevAiTestPanel';
import WakeWordControls from '../components/WakeWordControls';
import copy from '../constants/copy';
import colors from '../constants/colors';

export default function DashboardScreen() {
  const { preferences, assistant: a, health, connection } = useWalklin();
  const t = copy[preferences.language];
  const [toolsOpen, setToolsOpen] = useState(false);
  const french = preferences.language === 'French';
  const needsBackend = !connection.url;
  const cameraOn = !!a.cameraStream;
  const label = ({ inactive: a.pairedDevice ? (french ? 'En veille' : 'Standby') : (french ? 'T\u00e9l\u00e9phone d\u00e9connect\u00e9' : 'Phone disconnected'), starting: t.starting,
    active: t.active, stopping: t.stopping, stopped: french ? 'En veille' : 'Standby', error: t.error })[a.state];
  const duration = `${Math.floor(a.sessionSeconds / 60).toString().padStart(2, '0')}:${String(a.sessionSeconds % 60).padStart(2, '0')}`;
  return <Screen>
    <View style={styles.row}>
      <View style={s.brand}><View style={s.monogram}><Text accessible={false} allowFontScaling={false} style={s.mark}>W</Text></View><Text style={s.brandName}>walklin<Text style={{ color: colors.primary }}>.</Text></Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel={t.settings} onPress={() => router.push('/settings')} style={{ minHeight: 48, justifyContent: 'center' }}>
        <Badge label={t.settings} tone={a.pairedDevice ? 'success' : 'warning'} />
      </Pressable>
    </View>
    <Card style={s.hero}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t.assistant}</Text>
      <View style={styles.row}>
        <Badge label={cameraOn ? t.cameraOn : t.cameraOff} tone={cameraOn ? 'success' : 'muted'} />
        <Badge label={health.status === 'checking' ? t.checking : health.status === 'online' ? t.online : t.offline}
          tone={health.status === 'online' ? 'success' : health.status === 'offline' ? 'danger' : 'muted'} />
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{label}</Text>
      {health.configurationError && <Notice error text={french
        ? 'Configurez le serveur dans les param\u00e8tres pour connecter le t\u00e9l\u00e9phone.'
        : 'Configure the backend in Settings to connect this phone.'} />}
      <Button label={a.isActive ? (a.state === 'error' ? t.retryStop : t.stop) : a.state === 'stopping' ? t.stopping : a.state === 'starting' ? t.cancel : t.start}
        variant={a.isActive ? 'danger' : 'primary'} busy={a.state === 'stopping'} disabled={!!connection.url && !a.pairedDevice}
        onPress={() => {
          if (needsBackend) { router.push('/settings'); return; }
          if (a.state === 'starting') a.cancelStartup();
          else void a.handleMainPress();
        }} />
      {!a.pairedDevice && connection.url && <Button label={french ? 'Connecter le t\u00e9l\u00e9phone' : 'Connect phone'} busy={a.enrollmentBusy}
        onPress={() => { a.setSignedOut(false); void a.enroll(); }} />}
      {a.enrollmentError && <Notice error text={french ? 'Connexion du t\u00e9l\u00e9phone indisponible.' : 'Phone enrollment unavailable. Check the backend and try again.'} />}
      {health.status === 'offline' && !health.configurationError && <Button label={t.retry} variant="secondary" onPress={health.refresh} />}
      {a.activeSession && <View style={styles.row}><Text style={styles.body}>{t.duration}</Text><Text style={s.timer}>{duration}</Text></View>}
    </Card>
    {a.authenticationNotice && <Notice error text={`${french ? 'Connexion du t\u00e9l\u00e9phone expir\u00e9e.' : 'Phone authorization expired.'}${a.authenticationNotice === 'cleanup-unconfirmed' ? ` ${t.cleanupUnknown}` : ''}`} />}
    {a.sessionError && <Notice error text={a.sessionError} />}
    <DashboardRequests />
    <WakeWordControls />
    {cameraOn && <CameraPreview />}
    <Button label={t.manageAccess} variant="secondary" onPress={() => router.push('/dashboards')} />
    {__DEV__ && <>
      <DevAiTestPanel />
      <CameraAi openRecorder={() => setToolsOpen(true)} />
      <Button label={t.tools} variant="secondary" onPress={() => setToolsOpen(true)} />
      <LocalTools visible={toolsOpen} onClose={() => setToolsOpen(false)} />
    </>}
  </Screen>;
}
const s = StyleSheet.create({
  brand: { flexDirection: 'row', gap: 10, alignItems: 'center' }, monogram: { width: 34, height: 34, borderRadius: 12, backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center' },
  mark: { fontSize: 21, fontWeight: '800', color: colors.background }, brandName: { color: colors.text, fontSize: 25, fontWeight: '700', letterSpacing: -1 },
  hero: { borderRadius: 32, backgroundColor: '#15283A', gap: 20 },
  timer: { color: colors.primary, fontSize: 25, fontVariant: ['tabular-nums'], fontWeight: '600' },
});
