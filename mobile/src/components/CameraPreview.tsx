import { Linking, StyleSheet, Text, View } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, styles } from './ui';
import copy from '../constants/copy';
import { theme } from '../constants/theme';

export default function CameraPreview() {
  const { assistant: a, preferences } = useWalklin();
  const t = copy[preferences.language];
  const live = a.state === 'active' && !!a.cameraStream;
  return <View style={s.card}>
    <View style={[styles.row, s.header]}><Text style={styles.eyebrow}>{t.cameraPreview}</Text><Badge label={live ? t.cameraOn : t.cameraOff} tone={live ? 'success' : 'muted'} /></View>
    <View style={[s.preview, live ? { aspectRatio: theme.layout.cameraAspect } : { minHeight: 230 }]}>
      {live && a.cameraStream ? <RTCView accessibilityLabel={t.cameraPreview} style={s.video} streamURL={a.cameraStream.toURL()} objectFit="contain" />
        : <View style={s.empty}><View style={s.icon}><Text accessible={false} style={s.symbol}>▣</Text></View><Text style={[styles.sectionTitle, s.center]}>{a.isStarting ? t.starting : t.cameraIdle}</Text><Text style={[styles.body, s.center]}>{t.cameraHint}</Text></View>}
    </View>
    {live && <View style={s.permission}><Button label={preferences.language === 'French' ? 'Changer de caméra' : 'Switch camera'} variant="secondary" busy={a.cameraSwitching} onPress={() => { void a.handleSwitchCamera(); }} /></View>}
    {a.permission && !a.permission.granted && <View style={s.permission}><Button label={a.permission.canAskAgain ? t.allowCamera : t.openSettings} variant="secondary" onPress={() => { void (a.permission?.canAskAgain ? a.requestPermission() : Linking.openSettings()).catch(() => {}); }} /></View>}
  </View>;
}
const s = StyleSheet.create({
  card: { backgroundColor: theme.colors.card, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 24, overflow: 'hidden' },
  header: { padding: 16 }, preview: { backgroundColor: '#080F1B', width: '100%' },
  video: { flex: 1 }, empty: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20, gap: 12 },
  center: { textAlign: 'center' }, icon: { width: 48, height: 48, borderRadius: 16, backgroundColor: theme.colors.elevated, alignItems: 'center', justifyContent: 'center' },
  symbol: { color: theme.colors.primary, fontSize: 24 }, permission: { padding: 16 },
});
