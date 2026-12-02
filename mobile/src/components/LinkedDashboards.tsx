import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import colors from '../constants/colors';
import { ApiError } from '../services/walklinApi';
import { getConversationPermissions, listDashboards, revokeDashboard, updateConversationPermissions, type ConversationPermission } from '../services/dashboardLinks';
import { type DashboardLink } from '../services/linkContract';
import { theme } from '../constants/theme';
import copy from '../constants/copy';
type Props = { token: string; french: boolean; onAuthLost: () => void; active?: boolean; activeSessionId?: string; approvedCount?: number };
function LinkButton({ label, onPress, disabled = false, danger = false }: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, danger && styles.danger, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}
export default function LinkedDashboards({ token, french, onAuthLost, active = true, activeSessionId, approvedCount }: Props) {
  const t = copy[french ? 'French' : 'English'];
  const [links, setLinks] = useState<DashboardLink[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [permissions, setPermissions] = useState<ConversationPermission[]>([]);
  const lock = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const activeRef = useRef(active);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  const feedback = useCallback((error: unknown) => {
    const status = error instanceof ApiError ? error.status : 0;
    const messages: Record<number, [string, string]> = {
      401: ['Authentication expired. Pair your phone again.', 'Authentification expirée. Appairez à nouveau le téléphone.'],
      403: ['Permission denied. Use mobile authentication.', 'Accès refusé. Utilisez l’authentification mobile.'],
      404: ['Request or link no longer available.', 'Demande ou autorisation indisponible.'],
      429: ['Too many attempts. Wait before trying again.', 'Trop de tentatives. Patientez avant de réessayer.'],
      503: ['Backend temporarily unavailable.', 'Serveur temporairement indisponible.'],
    };
    setError(messages[status]?.[french ? 1 : 0] || (french ? 'Connexion impossible ou réponse invalide. Réessayez.' : 'Connection failed or invalid response. Try again.'));
    if (status === 401) onAuthLost();
  }, [french, onAuthLost]);
  const run = useCallback(async (action: (valid: () => boolean) => Promise<void>) => {
    if (lock.current || !mounted.current || !activeRef.current) return;
    lock.current = true; setBusy(true); setError(''); setSuccess('');
    const attempt = generation.current;
    const valid = () => mounted.current && activeRef.current && attempt === generation.current;
    try { await action(valid); } catch (error) { if (valid()) feedback(error); }
    finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        // A focus refresh may have arrived while this older request held the lock.
        if (activeRef.current && attempt !== generation.current) void runRef.current(refreshRef.current);
      }
    }
  }, [feedback]);
  const refresh = useCallback(async (valid: () => boolean) => {
    const found = await listDashboards(token);
    const conversation = activeSessionId ? await getConversationPermissions(token, activeSessionId) : [];
    if (valid()) { setLinks(found); setPermissions(conversation); setLoaded(true); }
  }, [token, activeSessionId]);
  const runRef = useRef(run);
  const refreshRef = useRef(refresh);
  useEffect(() => { runRef.current = run; refreshRef.current = refresh; }, [run, refresh]);
  useEffect(() => {
    activeRef.current = active;
    generation.current += 1;
    const attempt = generation.current;
    // Defer the focus refresh and ignore it if another focus/token change wins.
    void Promise.resolve().then(() => {
      if (!mounted.current || attempt !== generation.current) return;
      if (active) void runRef.current(refreshRef.current);
    });
  }, [active, token, activeSessionId, approvedCount]);
  const permissionFor = (linkId: string) => permissions.find(item => item.link_id === linkId);
  return <View style={styles.content}>
        <Text style={styles.eyebrow}>WALKLIN / {french ? 'ACCÈS SÉCURISÉ' : 'SECURE ACCESS'}</Text>
        {busy && <ActivityIndicator color={colors.primary} accessibilityLabel={french ? 'Chargement' : 'Loading'} />}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {!!success && <Text accessibilityLiveRegion="polite" style={styles.label}>{success}</Text>}
        <Text style={styles.heading}>{french ? 'Autorisations actuelles' : 'Current authorizations'}</Text>
        {loaded && links.length === 0 && <View style={styles.card}><Text style={styles.heading}>{t.noDashboards}</Text><Text style={styles.copy}>{t.noDashboardsHint}</Text></View>}
        {links.map(link => <View key={link.link_id} style={styles.card}>
          <Text style={styles.heading}>{link.dashboard_name}</Text>
          <Text style={styles.copy}>{new Date(link.approved_at).toLocaleString(french ? 'fr-FR' : 'en-US')}</Text>
          <Text style={styles.label}>{link.status === 'active' ? (french ? 'Autorisé' : 'Authorized') : (french ? 'Révoqué' : 'Revoked')}</Text>
          {link.status === 'active' && activeSessionId && permissionFor(link.link_id) && <View style={styles.permissions}>
            <Text style={styles.permissionHeading}>{french ? 'Autorisations de conversation pour cette session' : 'Conversation permissions for this session'}</Text>
            <View style={styles.permissionRow}>
              <Text style={styles.copy}>{french ? 'Partager la conversation en direct' : 'Share live conversation'}</Text>
              <Switch
                accessibilityLabel={french ? 'Partager la conversation en direct' : 'Share live conversation'}
                value={permissionFor(link.link_id)?.enabled ?? false}
                disabled={busy}
                onValueChange={value => { const current = permissionFor(link.link_id); if (!current || !activeSessionId) return; void run(async valid => { const updated = await updateConversationPermissions(token, activeSessionId, link.link_id, value, current.interactive_enabled); if (valid()) setPermissions(items => items.map(item => item.link_id === link.link_id ? { ...item, enabled: updated.enabled, interactive_enabled: updated.interactive_enabled } : item)); }); }}
              />
            </View>
            <View style={styles.permissionRow}>
              <Text style={styles.copy}>{french ? 'Autoriser les questions du dashboard' : 'Allow dashboard AI questions'}</Text>
              <Switch
                accessibilityLabel={french ? 'Autoriser les questions du dashboard' : 'Allow dashboard AI questions'}
                value={permissionFor(link.link_id)?.interactive_enabled ?? false}
                disabled={busy}
                onValueChange={value => { const current = permissionFor(link.link_id); if (!current || !activeSessionId) return; void run(async valid => { const updated = await updateConversationPermissions(token, activeSessionId, link.link_id, current.enabled, value); if (valid()) setPermissions(items => items.map(item => item.link_id === link.link_id ? { ...item, enabled: updated.enabled, interactive_enabled: updated.interactive_enabled } : item)); }); }}
              />
            </View>
            <Text style={styles.muted}>{french ? 'Désactivées par défaut. Ces autorisations ne donnent pas accès à la mémoire historique ni à Gemini.' : 'Off by default. These permissions do not grant Historical Memory or Gemini access.'}</Text>
          </View>}
          {link.status === 'active' && <LinkButton label={french ? 'Révoquer l’accès' : 'Revoke access'} onPress={() => Alert.alert(french ? 'Révoquer ce tableau de bord ?' : 'Revoke this dashboard?', french ? 'Ce navigateur perdra l’accès aux sessions caméra.' : 'This browser will lose access to camera sessions.', [
            { text: french ? 'Annuler' : 'Cancel', style: 'cancel' },
            { text: french ? 'Révoquer' : 'Revoke', style: 'destructive', onPress: () => { void run(async valid => { await revokeDashboard(token, link.link_id); if (valid()) { setLinks(current => current.filter(item => item.link_id !== link.link_id)); setSuccess(french ? 'Accès révoqué.' : 'Access revoked.'); } }); } },
          ])} disabled={busy} danger />}
        </View>)}
        <LinkButton label={french ? 'Actualiser les autorisations' : 'Refresh authorizations'} onPress={() => { void run(refresh); }} disabled={busy} />
  </View>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { gap: theme.space.lg, width: '100%' },
  eyebrow: { color: colors.primary, fontSize: 11, fontWeight: '700', letterSpacing: 2 },
  title: { color: colors.text, fontSize: 27, fontWeight: '700', flexShrink: 1 },
  heading: { color: colors.text, fontSize: 18, fontWeight: '600' },
  copy: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  label: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  card: { padding: 20, borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, gap: 16 },
  permissions: { gap: 12, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border },
  permissionHeading: { color: colors.text, fontSize: 15, fontWeight: '600' },
  permissionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  button: { minHeight: theme.layout.minTouch + 6, borderRadius: theme.radius.control, padding: 16, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.text, fontWeight: '600', fontSize: 15 },
  danger: { borderWidth: 1, borderColor: colors.danger }, disabled: { opacity: 0.45 },
  error: { color: colors.danger, fontSize: 15, lineHeight: 23 },
});
