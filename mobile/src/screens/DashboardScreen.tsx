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
  const label = ({ inactive: a.pairedDevice ? (french ? 'En veille' : 'Standby') : t.unpaired, starting: t.starting,
    active: t.active, stopping: t.stopping, stopped: french ? 'En veille' : 'Standby', error: t.error })[a.state];
  const duration = `${Math.floor(a.sessionSeconds / 60).toString().padStart(2, '0')}:${String(a.sessionSeconds % 60).padStart(2, '0')}`;
  return <Screen>
    <View style={styles.row}>
      <View style={s.brand}><View style={s.monogram}><Text accessible={false} allowFontScaling={false} style={s.mark}>W</Text></View><Text style={s.brandName}>walklin<Text style={{ color: colors.primary }}>.</Text></Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel={a.pairedDevice || needsBackend ? t.settings : t.pairPhone} onPress={() => a.pairedDevice || needsBackend ? router.push('/settings') : a.setPairingModalVisible(true)} style={{ minHeight: 48, justifyContent: 'center' }}>
        <Badge label={a.pairedDevice || needsBackend ? t.settings : t.pairPhone} tone={a.pairedDevice ? 'success' : 'warning'} />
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
        ? 'Configurez le serveur dans les param?tres avant d?associer le t?l?phone.'
        : 'Configure the backend in Settings before pairing.'} />}
      <Button label={a.isActive ? (a.state === 'error' ? t.retryStop : t.stop) : a.state === 'stopping' ? t.stopping : a.state === 'starting' ? t.cancel : t.start}
        variant={a.isActive ? 'danger' : 'primary'} busy={a.state === 'stopping'}
        onPress={() => {
          if (needsBackend) { router.push('/settings'); return; }
          if (a.state === 'starting') a.cancelStartup();
          else void a.handleMainPress();
        }} />
      {health.status === 'offline' && !health.configurationError && <Button label={t.retry} variant="secondary" onPress={health.refresh} />}
      {a.activeSession && <View style={styles.row}><Text style={styles.body}>{t.duration}</Text><Text style={s.timer}>{duration}</Text></View>}
    </Card>
    {a.authenticationNotice && <Notice error text={`${t.pairExpired}${a.authenticationNotice === 'cleanup-unconfirmed' ? ` ${t.cleanupUnknown}` : ''}`} />}
    {a.sessionError && <Notice error text={a.sessionError} />}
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
