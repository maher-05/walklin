import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import colors from '../constants/colors';
import { ApiError } from '../services/walklinApi';
import { approveDashboard, listDashboards, previewDashboard, revokeDashboard } from '../services/dashboardLinks';
import { remainingSeconds, type DashboardLink, type LinkPreview } from '../services/linkContract';
import { theme } from '../constants/theme';
import copy from '../constants/copy';
type Props = { token: string; french: boolean; onAuthLost: () => void; active?: boolean };
function LinkButton({ label, onPress, disabled = false, danger = false }: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, danger && styles.danger, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}
export default function LinkedDashboards({ token, french, onAuthLost, active = true }: Props) {
  const visible = active;
  const t = copy[french ? 'French' : 'English'];
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const [links, setLinks] = useState<DashboardLink[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const lock = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const activeRef = useRef(active);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  const feedback = useCallback((error: unknown) => {
    const status = error instanceof ApiError ? error.status : 0;
    const messages: Record<number, [string, string]> = {
      400: ['Invalid or expired approval code.', 'Code invalide ou expiré.'],
      401: ['Authentication expired. Pair your phone again.', 'Authentification expirée. Appairez à nouveau le téléphone.'],
      403: ['Permission denied. Use mobile authentication.', 'Accès refusé. Utilisez l’authentification mobile.'],
      404: ['Request or link no longer available.', 'Demande ou autorisation indisponible.'],
      409: ['The request is no longer pending. Generate a new code.', 'Demande terminée. Générez un nouveau code.'],
      422: ['Check the eight-digit approval code.', 'Vérifiez le code à huit chiffres.'],
      429: ['Too many attempts. Wait before trying again.', 'Trop de tentatives. Patientez avant de réessayer.'],
      503: ['Backend temporarily unavailable.', 'Serveur temporairement indisponible.'],
    };
    setError(messages[status]?.[french ? 1 : 0] || (french ? 'Connexion impossible ou réponse invalide. Réessayez.' : 'Connection failed or invalid response. Try again.'));
    if ([400, 404, 409].includes(status)) setPreview(null);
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
    if (valid()) { setLinks(found); setLoaded(true); }
  }, [token]);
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
      setPreview(null); setCode(''); setError(''); setSuccess('');
      if (active) void runRef.current(refreshRef.current);
    });
  }, [active, token]);
  const expired = preview ? remainingSeconds(preview.expires_at, now) === 0 : false;
  return <View style={styles.content}>
        <Text style={styles.eyebrow}>WALKLIN / {french ? 'ACCÈS SÉCURISÉ' : 'SECURE ACCESS'}</Text>
        <Text style={styles.copy}>{t.linkHelp}</Text>
        {!preview ? <View style={styles.card}>
          <Text style={styles.label}>{french ? 'Code d’autorisation' : 'Approval code'}</Text>
          <TextInput style={styles.input} accessibilityLabel={french ? 'Code à huit chiffres' : 'Eight-digit approval code'} value={code} onChangeText={value => { setCode(value.replace(/\D/g, '').slice(0, 8)); setSuccess(''); }} keyboardType="number-pad" maxLength={8} placeholder="0000 0000" placeholderTextColor={colors.muted} editable={!busy} autoComplete="off" />
          <LinkButton label={french ? 'Vérifier la demande' : 'Preview request'} onPress={() => { void run(async valid => { const result = await previewDashboard(token, code); if (valid()) { setPreview(result); setNow(Date.now()); } }); }} disabled={busy || !/^\d{8}$/.test(code)} />
        </View> : <View style={styles.card}>
          <Text style={styles.eyebrow}>{french ? 'VÉRIFIER AVANT D’AUTORISER' : 'REVIEW BEFORE APPROVING'}</Text>
          <Text style={styles.title}>{preview.dashboard_name}</Text>
          <Text style={styles.copy}>{french ? 'Ce nom est une étiquette déclarée par le navigateur, pas une identité vérifiée.' : 'This name is a self-declared browser label, not a verified identity.'}</Text>
          <Text style={styles.copy}>{french ? 'L’approbation donne à ce tableau de bord accès aux sessions caméra en direct autorisées de votre téléphone.' : 'Approval grants this dashboard access to authorized live camera sessions from your phone.'}</Text>
          <Text accessibilityLiveRegion="polite" style={styles.label}>{expired ? (french ? 'Code expiré' : 'Code expired') : `${french ? 'Expire dans' : 'Expires in'} ${remainingSeconds(preview.expires_at, now)}s`}</Text>
          <LinkButton label={french ? 'Autoriser ce tableau de bord' : 'Approve this dashboard'} onPress={() => {
            if (!preview || remainingSeconds(preview.expires_at) === 0) return;
            void run(async valid => {
              await approveDashboard(token, code);
              if (!valid()) return;
              setPreview(null); setCode(''); setSuccess(french ? 'Tableau de bord autorisé.' : 'Dashboard approved.');
              await refresh(valid);
            });
          }} disabled={busy || expired} />
          <LinkButton label={french ? 'Annuler sans autoriser' : 'Cancel without approving'} onPress={() => { setPreview(null); setCode(''); }} disabled={busy} />
        </View>}
        {busy && <ActivityIndicator color={colors.primary} accessibilityLabel={french ? 'Chargement' : 'Loading'} />}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {!!success && <Text accessibilityLiveRegion="polite" style={styles.label}>{success}</Text>}
        <Text style={styles.heading}>{french ? 'Autorisations actuelles' : 'Current authorizations'}</Text>
        {loaded && links.length === 0 && <View style={styles.card}><Text style={styles.heading}>{t.noDashboards}</Text><Text style={styles.copy}>{t.noDashboardsHint}</Text></View>}
        {links.map(link => <View key={link.link_id} style={styles.card}>
          <Text style={styles.heading}>{link.dashboard_name}</Text>
          <Text style={styles.copy}>{new Date(link.approved_at).toLocaleString(french ? 'fr-FR' : 'en-US')}</Text>
          <Text style={styles.label}>{link.status === 'active' ? (french ? 'Autorisé' : 'Authorized') : (french ? 'Révoqué' : 'Revoked')}</Text>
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
  input: { borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 16, minHeight: 60, color: colors.text, fontSize: 26, letterSpacing: 5, textAlign: 'center' },
  button: { minHeight: theme.layout.minTouch + 6, borderRadius: theme.radius.control, padding: 16, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.text, fontWeight: '600', fontSize: 15 },
  danger: { borderWidth: 1, borderColor: colors.danger }, disabled: { opacity: 0.45 },
  error: { color: colors.danger, fontSize: 15, lineHeight: 23 },
});
