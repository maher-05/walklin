import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Switch, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ApiError } from '../services/walklinApi';
import { getConversationPermissions, listDashboards, updateConversationPermissions, type ConversationPermission } from '../services/dashboardLinks';
import type { DashboardLink } from '../services/linkContract';
import { Button } from './ui';
import colors from '../constants/colors';

type Props = {
  token: string;
  french: boolean;
  activeSessionId?: string;
  active?: boolean;
  links?: DashboardLink[];
  onAuthLost: () => void;
};

export default function ConversationPermissions({ token, french, activeSessionId, active = true, links, onAuthLost }: Props) {
  const [ownedLinks, setOwnedLinks] = useState<DashboardLink[]>(links ?? []);
  const [permissions, setPermissions] = useState<ConversationPermission[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const mounted = useRef(true);
  const focused = useRef(true);

  useEffect(() => () => { mounted.current = false; generation.current += 1; }, []);

  const feedback = useCallback((cause: unknown) => {
    const status = cause instanceof ApiError ? cause.status : 0;
    const messages: Record<number, [string, string]> = {
      401: ['Authentication expired. Pair your phone again.', 'Authentification expirée. Appairez à nouveau le téléphone.'],
      403: ['Permission denied. Only the owning phone can change these settings.', 'Accès refusé. Seul le téléphone propriétaire peut modifier ces réglages.'],
      404: ['Dashboard link no longer exists.', 'Le lien du tableau de bord n’existe plus.'],
      409: ['The assistant session has ended. Start it before changing chat settings.', 'La session assistant est terminée. Démarrez-la avant de modifier ces réglages.'],
      503: ['The backend is temporarily unavailable.', 'Le serveur est temporairement indisponible.'],
    };
    setError(messages[status]?.[french ? 1 : 0] ?? (french ? 'Impossible de charger les autorisations.' : 'Could not load dashboard permissions.'));
    if (status === 401) onAuthLost();
  }, [french, onAuthLost]);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    if (!active || !activeSessionId || !focused.current) {
      if (generation.current === current) { setPermissions([]); setLoaded(false); }
      return;
    }
    setBusy(true); setError('');
    try {
      const found = links ?? await listDashboards(token);
      const state = await getConversationPermissions(token, activeSessionId);
      if (!mounted.current || generation.current !== current) return;
      setOwnedLinks(found); setPermissions(state); setLoaded(true);
    } catch (cause) {
      if (mounted.current && generation.current === current) { setLoaded(false); feedback(cause); }
    } finally {
      if (mounted.current && generation.current === current) setBusy(false);
    }
  }, [active, activeSessionId, feedback, links, token]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    return () => { focused.current = false; };
  }, [refresh]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => subscription.remove();
  }, [refresh]);

  async function update(linkId: string, enabled: boolean, interactiveEnabled: boolean) {
    if (!activeSessionId || busy) return;
    const current = ++generation.current;
    setBusy(true); setError('');
    try {
      const result = await updateConversationPermissions(token, activeSessionId, linkId, enabled, interactiveEnabled);
      if (!mounted.current || generation.current !== current) return;
      setPermissions(items => items.map(item => item.link_id === linkId ? { ...item, enabled: result.enabled, interactive_enabled: result.interactive_enabled } : item));
    } catch (cause) {
      if (mounted.current && generation.current === current) feedback(cause);
    } finally {
      if (mounted.current && generation.current === current) setBusy(false);
    }
  }

  const activeLinks = ownedLinks.filter(item => item.status === 'active');
  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: '600' }}>{french ? 'Chat dashboard en direct' : 'Live Dashboard Chat'}</Text>
    {!activeSessionId && <Text style={{ color: colors.muted, lineHeight: 21 }}>{french ? 'Démarrez une session assistant pour gérer le partage par session.' : 'Start an assistant session to manage sharing for that session.'}</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
    {activeSessionId && loaded && activeLinks.length === 0 && <Text style={{ color: colors.muted }}>{french ? 'Aucun tableau de bord autorisé.' : 'No approved dashboards are available.'}</Text>}
    {activeSessionId && activeLinks.map(link => {
      const permission = permissions.find(item => item.link_id === link.link_id);
      if (!permission) return null;
      return <View key={link.link_id} style={{ gap: 8 }}>
        <Text style={{ color: colors.text, fontWeight: '600' }}>{link.dashboard_name}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ color: colors.muted, flex: 1 }}>{french ? 'Partager la conversation en direct' : 'Share live conversation'}</Text>
          <Switch accessibilityLabel={french ? 'Partager la conversation en direct' : 'Share live conversation'} value={permission.enabled} disabled={busy} onValueChange={value => { void update(link.link_id, value, permission.interactive_enabled); }} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ color: colors.muted, flex: 1 }}>{french ? 'Autoriser les questions IA du dashboard' : 'Allow dashboard AI questions'}</Text>
          <Switch accessibilityLabel={french ? 'Autoriser les questions IA du dashboard' : 'Allow dashboard AI questions'} value={permission.interactive_enabled} disabled={busy} onValueChange={value => { void update(link.link_id, permission.enabled, value); }} />
        </View>
      </View>;
    })}
    {activeSessionId && <>
      {busy && <ActivityIndicator color={colors.primary} accessibilityLabel={french ? 'Chargement' : 'Loading'} />}
      <Button label={french ? 'Actualiser les autorisations' : 'Refresh permissions'} variant="secondary" disabled={busy} onPress={() => { void refresh(); }} />
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19 }}>{french ? 'Les deux autorisations sont désactivées par défaut et ne donnent pas accès à Gemini ou à la mémoire historique.' : 'Both permissions are off by default and do not grant Gemini or Historical Memory access.'}</Text>
    </>}
  </View>;
}
