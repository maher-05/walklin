import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import colors from '../constants/colors';
import { ApiError } from '../services/walklinApi';
import { approveDashboard, listDashboards, previewDashboard, revokeDashboard } from '../services/dashboardLinks';
import { remainingSeconds, type DashboardLink, type LinkPreview } from '../services/linkContract';
type Props = { token: string; french: boolean; onAuthLost: () => void };
export default function LinkedDashboards({ token, french, onAuthLost }: Props) {
  const [visible, setVisible] = useState(false);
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
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  function feedback(error: unknown) {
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
  }
  async function run(action: (valid: () => boolean) => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setSuccess('');
    const attempt = generation.current;
    const valid = () => mounted.current && attempt === generation.current;
    try { await action(valid); } catch (error) { if (valid()) feedback(error); }
    finally { lock.current = false; if (valid()) setBusy(false); }
  }
  async function refresh(valid: () => boolean) {
    const found = await listDashboards(token);
    if (valid()) { setLinks(found); setLoaded(true); }
  }
  function close() {
    if (lock.current) return;
    generation.current += 1; setVisible(false); setPreview(null); setCode(''); setError(''); setSuccess('');
  }
  const expired = preview ? remainingSeconds(preview.expires_at, now) === 0 : false;
  const button = (label: string, action: () => void, disabled = false, danger = false) => <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={action} style={[styles.button, danger && styles.danger, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
  return <>
    {button(french ? 'Tableaux de bord associés' : 'Linked Dashboards', () => { setVisible(true); void run(refresh); })}
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.eyebrow}>WALKLIN / {french ? 'ACCÈS SÉCURISÉ' : 'SECURE ACCESS'}</Text>
        <Text accessibilityRole="header" style={styles.title}>{french ? 'Tableaux de bord associés' : 'Linked Dashboards'}</Text>
        <Text style={styles.copy}>{french ? 'Générez un code sur le navigateur appairé, puis saisissez ses huit chiffres ici.' : 'Generate an approval code in your paired browser, then enter its eight digits here.'}</Text>
        {!preview ? <View style={styles.card}>
          <Text style={styles.label}>{french ? 'Code d’autorisation' : 'Approval code'}</Text>
          <TextInput style={styles.input} accessibilityLabel={french ? 'Code à huit chiffres' : 'Eight-digit approval code'} value={code} onChangeText={value => { setCode(value.replace(/\D/g, '').slice(0, 8)); setSuccess(''); }} keyboardType="number-pad" maxLength={8} placeholder="0000 0000" placeholderTextColor={colors.muted} editable={!busy} autoComplete="off" />
          {button(french ? 'Vérifier la demande' : 'Preview request', () => { void run(async valid => { const result = await previewDashboard(token, code); if (valid()) { setPreview(result); setNow(Date.now()); } }); }, busy || !/^\d{8}$/.test(code))}
        </View> : <View style={styles.card}>
          <Text style={styles.eyebrow}>{french ? 'VÉRIFIER AVANT D’AUTORISER' : 'REVIEW BEFORE APPROVING'}</Text>
          <Text style={styles.title}>{preview.dashboard_name}</Text>
          <Text style={styles.copy}>{french ? 'Ce nom est une étiquette déclarée par le navigateur, pas une identité vérifiée.' : 'This name is a self-declared browser label, not a verified identity.'}</Text>
          <Text style={styles.copy}>{french ? 'L’approbation donne à ce tableau de bord accès aux sessions caméra en direct autorisées de votre téléphone.' : 'Approval grants this dashboard access to authorized live camera sessions from your phone.'}</Text>
          <Text accessibilityLiveRegion="polite" style={styles.label}>{expired ? (french ? 'Code expiré' : 'Code expired') : `${french ? 'Expire dans' : 'Expires in'} ${remainingSeconds(preview.expires_at, now)}s`}</Text>
          {button(french ? 'Autoriser ce tableau de bord' : 'Approve this dashboard', () => {
            if (!preview || remainingSeconds(preview.expires_at) === 0) return;
            void run(async valid => {
              await approveDashboard(token, code);
              if (!valid()) return;
              setPreview(null); setCode(''); setSuccess(french ? 'Tableau de bord autorisé.' : 'Dashboard approved.');
              await refresh(valid);
            });
          }, busy || expired)}
          {button(french ? 'Annuler sans autoriser' : 'Cancel without approving', () => { setPreview(null); setCode(''); }, busy)}
        </View>}
        {busy && <ActivityIndicator color={colors.primary} accessibilityLabel={french ? 'Chargement' : 'Loading'} />}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {!!success && <Text accessibilityLiveRegion="polite" style={styles.label}>{success}</Text>}
        <Text style={styles.heading}>{french ? 'Autorisations actuelles' : 'Current authorizations'}</Text>
        {loaded && links.length === 0 && <Text style={styles.copy}>{french ? 'Aucun tableau de bord associé.' : 'No linked dashboards yet.'}</Text>}
        {links.map(link => <View key={link.link_id} style={styles.card}>
          <Text style={styles.heading}>{link.dashboard_name}</Text>
          <Text style={styles.copy}>{new Date(link.approved_at).toLocaleString(french ? 'fr-FR' : 'en-US')}</Text>
          <Text style={styles.label}>{link.status === 'active' ? (french ? 'Autorisé' : 'Authorized') : (french ? 'Révoqué' : 'Revoked')}</Text>
          {link.status === 'active' && button(french ? 'Révoquer l’accès' : 'Revoke access', () => Alert.alert(french ? 'Révoquer ce tableau de bord ?' : 'Revoke this dashboard?', french ? 'Ce navigateur perdra l’accès aux sessions caméra.' : 'This browser will lose access to camera sessions.', [
            { text: french ? 'Annuler' : 'Cancel', style: 'cancel' },
            { text: french ? 'Révoquer' : 'Revoke', style: 'destructive', onPress: () => { void run(async valid => { await revokeDashboard(token, link.link_id); if (valid()) { setLinks(current => current.filter(item => item.link_id !== link.link_id)); setSuccess(french ? 'Accès révoqué.' : 'Access revoked.'); } }); } },
          ]), busy, true)}
        </View>)}
        {button(french ? 'Actualiser les autorisations' : 'Refresh authorizations', () => { void run(refresh); }, busy)}
        {button(french ? 'Retour au tableau de bord' : 'Back to dashboard', close, busy)}
      </ScrollView>
    </Modal>
  </>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 24, paddingTop: 48, paddingBottom: 48, gap: 16, width: '100%', maxWidth: 680, alignSelf: 'center' },
  eyebrow: { color: colors.primary, fontSize: 11, fontWeight: '700', letterSpacing: 2 },
  title: { color: colors.text, fontSize: 27, fontWeight: '700', flexShrink: 1 },
  heading: { color: colors.text, fontSize: 18, fontWeight: '600' },
  copy: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  label: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  card: { padding: 20, borderRadius: 20, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, gap: 16 },
  input: { borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 16, minHeight: 60, color: colors.text, fontSize: 26, letterSpacing: 5, textAlign: 'center' },
  button: { minHeight: 50, borderRadius: 14, padding: 14, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.text, fontWeight: '600', fontSize: 15 },
  danger: { borderWidth: 1, borderColor: colors.danger }, disabled: { opacity: 0.45 },
  error: { color: colors.danger, fontSize: 15, lineHeight: 23 },
});
