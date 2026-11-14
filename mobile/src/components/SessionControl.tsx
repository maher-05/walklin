import { Text } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, styles } from './ui';
import copy from '../constants/copy';

/** Keep an obvious Stop action available on both secondary routes. */
export default function SessionControl() {
  const { assistant: a, preferences } = useWalklin();
  const t = copy[preferences.language];
  if (!a.activeSession) return null;
  return <Card><Badge label={a.state === 'active' ? t.cameraOn : t.cameraOff} tone={a.state === 'active' ? 'success' : 'muted'} /><Text style={styles.body}>{t.session} · {Math.floor(a.sessionSeconds / 60)}:{String(a.sessionSeconds % 60).padStart(2, '0')}</Text><Button label={a.state === 'stopping' ? t.stopping : t.stop} variant="danger" busy={a.isStarting} onPress={() => { void a.handleMainPress(); }} /></Card>;
}
