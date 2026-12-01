import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, TextInput } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { ApiConfigurationError, BackendSwitchBlockedError, resolveApiBaseUrl } from '../services/apiConfig';
import { RequestTimeoutError, testBackendConnection } from '../services/walklinApi';
import { Button, Card, Notice, styles } from './ui';
import colors from '../constants/colors';

const labels = {
  English: {
    title: 'Backend Connection', address: 'Backend API URL', current: 'Current backend', unset: 'Not configured',
    test: 'Test Connection', save: 'Save Connection', testing: 'Testing connection…',
    reachable: 'Walklin backend is reachable. Pairing and AI readiness are checked separately.',
    unreachable: 'Could not reach a Walklin backend. Check the address, Wi-Fi, and server.',
    timeout: 'Connection test timed out. Check Wi-Fi and confirm the server is running.',
    saved: 'Connection saved.', saveError: 'Could not save the connection. Try again.',
    active: 'Stop the camera session before changing the backend.',
    busy: 'Wait for the current operation to finish before changing the backend.',
    confirm: 'Changing the backend clears phone authorization and session data. The phone will connect to the new backend automatically.',
    cancel: 'Cancel',
    missing: 'Enter the backend API URL.',
    absolute: 'Enter a complete HTTP or HTTPS URL with a valid host.',
    privateLan: 'HTTP requires a private LAN IPv4 address. Use HTTPS for other addresses.',
    components: 'Remove credentials, query parameters, and fragments from the URL.',
    path: 'The backend URL path must end in /api/v1.',
  },
  French: {
    title: 'Connexion au serveur', address: 'URL de l’API du serveur', current: 'Serveur actuel', unset: 'Non configuré',
    test: 'Tester la connexion', save: 'Enregistrer la connexion', testing: 'Test de connexion en cours…',
    reachable: 'Le serveur Walklin répond. L’association et la disponibilité de l’IA sont vérifiées séparément.',
    unreachable: 'Serveur Walklin inaccessible. Vérifiez l’adresse, le Wi-Fi et le serveur.',
    timeout: 'Le test a expiré. Vérifiez le Wi-Fi et assurez-vous que le serveur est démarré.',
    saved: 'Connexion enregistrée.', saveError: 'Impossible d’enregistrer la connexion. Réessayez.',
    active: 'Arrêtez la session caméra avant de changer de serveur.',
    busy: 'Attendez la fin de l’opération en cours avant de changer de serveur.',
    confirm: 'Le changement de serveur efface l’association et les données de session. Le t\u00e9l\u00e9phone se connectera automatiquement au nouveau serveur.',
    cancel: 'Annuler',
    missing: 'Saisissez l’URL de l’API du serveur.',
    absolute: 'Saisissez une URL HTTP ou HTTPS complète avec un hôte valide.',
    privateLan: 'HTTP exige une adresse IPv4 privée du réseau local. Utilisez HTTPS pour les autres adresses.',
    components: 'Supprimez les identifiants, les paramètres de requête et les fragments de l’URL.',
    path: 'Le chemin de l’URL du serveur doit se terminer par /api/v1.',
  },
} as const;

type Message = keyof typeof labels.English;

export default function BackendConnectionSettings() {
  const { connection, saveBackend, assistant, preferences } = useWalklin();
  const t = labels[preferences.language];
  const [draft, setDraft] = useState<string | null>(null);
  const [message, setMessage] = useState<{ key: Message; error?: boolean }>();
  const [testing, setTesting] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const value = draft ?? connection.url ?? '';
  const active = Boolean(assistant.activeSession || assistant.cameraStream);
  const blocked = connection.busy || assistant.isStarting || !assistant.canSwitchBackend();
  const disabled = !connection.ready || active || blocked || connection.switching || testing;

  async function testConnection() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setMessage(undefined);
    setTesting(true);
    try {
      await testBackendConnection(value, controller.signal);
      if (!controller.signal.aborted) setMessage({ key: 'reachable' });
    } catch (error) {
      if (!controller.signal.aborted) setMessage({
        key: error instanceof ApiConfigurationError ? error.issue : error instanceof RequestTimeoutError ? 'timeout' : 'unreachable',
        error: true,
      });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setTesting(false);
    }
  }

  async function save(url: string) {
    try {
      await saveBackend(url);
      setDraft(null);
      setMessage({ key: 'saved' });
    } catch (error) {
      setMessage({ key: error instanceof BackendSwitchBlockedError ? 'busy' : 'saveError', error: true });
    }
  }

  function confirmSave() {
    if (disabled) return;
    try {
      const url = resolveApiBaseUrl(value);
      if (connection.url && connection.url !== url) {
        Alert.alert(t.title, t.confirm, [
          { text: t.cancel, style: 'cancel' },
          { text: t.save, onPress: () => { void save(url); } },
        ]);
      } else {
        void save(url);
      }
    } catch (error) {
      setMessage({ key: error instanceof ApiConfigurationError ? error.issue : 'saveError', error: true });
    }
  }

  return <Card>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{t.title}</Text>
    <Text style={styles.label}>{t.current}</Text>
    <Text selectable style={styles.body}>{connection.url ?? t.unset}</Text>
    <Text style={styles.label}>{t.address}</Text>
    <TextInput accessibilityLabel={t.address} accessibilityState={{ disabled }} editable={!disabled}
      autoCapitalize="none" autoCorrect={false} keyboardType="url" style={styles.input}
      value={value} onChangeText={text => { setDraft(text); setMessage(undefined); }} />
    <Button label={t.test} variant="secondary" disabled={disabled} onPress={() => { void testConnection(); }} />
    <Button label={t.save} disabled={disabled} busy={connection.switching} onPress={confirmSave} />
    {testing && <>
      <ActivityIndicator color={colors.primary} />
      <Notice text={t.testing} />
    </>}
    {active ? <Notice text={t.active} /> : blocked && <Notice text={t.busy} />}
    {message && <Notice text={t[message.key]} error={message.error} />}
  </Card>;
}
