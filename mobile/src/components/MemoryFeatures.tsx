import { useEffect, useRef, useState } from 'react';
import { Switch, Text, TextInput, View } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import {
  ApiError,
  getMemorySettings,
  setMemorySettings,
  askHistoricalMemory,
  type MemoryAnswer,
} from '../services/walklinApi';
import { speak } from '../services/speechService';
import { Button, Card, Notice, styles } from './ui';
import colors from '../constants/colors';

export default function MemoryFeatures() {
  const { assistant: a, preferences: p } = useWalklin();

  const french = p.language === 'French';
  const token = a.pairedDevice?.access_token;
  const identity = a.memoryIdentity;

  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [settingsAuthenticationRejected, setSettingsAuthenticationRejected] = useState(false);
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState<MemoryAnswer | null>(null);
  const [reload, setReload] = useState(0);

  const generation = useRef(0);
  const operation = useRef(false);

  useEffect(() => {
    const current = ++generation.current;

    operation.current = false;
    void Promise.resolve().then(() => {
      if (generation.current !== current) return;
      setEnabled(false);
      setReady(false);
      setBusy(false);
      setError('');
      setSettingsAuthenticationRejected(false);
      setAnswer(null);
      setQuery('');
      setLoading(Boolean(token && identity));
    });

    if (!token || !identity) return () => {
      if (generation.current === current) generation.current = current + 1;
    };

    void getMemorySettings(token, identity)
      .then(result => {
        if (generation.current !== current) return;

        if (typeof result.image_retrieval_enabled !== 'boolean') {
          throw new Error('Invalid memory settings');
        }

        setEnabled(result.image_retrieval_enabled);
        setSettingsAuthenticationRejected(false);
        setReady(true);
      })
      .catch((cause: unknown) => {
        if (generation.current !== current) return;

        setSettingsAuthenticationRejected(cause instanceof ApiError && cause.status === 401 && cause.code === 'invalid_bearer');

        setError(
          french
            ? 'Impossible de charger les réglages de mémoire.'
            : 'Could not load memory settings.'
        );
      })
      .finally(() => {
        if (generation.current === current) {
          setLoading(false);
        }
      });

    return () => {
      if (generation.current === current) generation.current = current + 1;
    };
  }, [token, identity, french, reload]);

  async function toggle(value: boolean) {
    if (
      !token ||
      !identity ||
      !ready ||
      loading ||
      operation.current
    ) return;

    const current = generation.current;

    operation.current = true;
    setBusy(true);
    setError('');

    if (!value) {
      setAnswer(null);
      setQuery('');
    }

    try {
      const result = await setMemorySettings(
        token,
        identity,
        value
      );

      if (generation.current !== current) return;

      if (typeof result.image_retrieval_enabled !== 'boolean') {
        throw new Error('Invalid memory settings');
      }

      setEnabled(result.image_retrieval_enabled);

      if (!result.image_retrieval_enabled) {
        setAnswer(null);
        setQuery('');
      }
    } catch {
      if (generation.current !== current) return;

      setReady(false);
      setEnabled(false);

      setError(
        french
          ? 'Modification non confirmée. Rechargez les réglages.'
          : 'Update could not be confirmed. Reload settings.'
      );
    } finally {
      if (generation.current === current) {
        operation.current = false;
        setBusy(false);
      }
    }
  }

  async function ask() {
    const question = query.trim();

    if (
      !token ||
      !identity ||
      !enabled ||
      !ready ||
      loading ||
      operation.current ||
      !question
    ) return;

    const current = generation.current;

    operation.current = true;
    setBusy(true);
    setError('');
    setAnswer(null);

    try {
      const result = await askHistoricalMemory(
        token,
        identity,
        question,
        french ? 'fr' : 'en'
      );

      if (generation.current !== current) return;

      if (
        !result ||
        typeof result.answer !== 'string' ||
        !Array.isArray(result.results) ||
        !['confirmed', 'uncertain', 'no_evidence'].includes(
          result.status
        )
      ) {
        throw new Error('Invalid historical response');
      }

      setAnswer(result);

      if (p.voiceFeedbackEnabled && result.answer.trim()) {
        void speak(
          result.answer,
          french ? 'french' : 'english'
        );
      }
    } catch {
      if (generation.current !== current) return;

      setError(
        french
          ? 'Recherche historique indisponible.'
          : 'Historical search is unavailable.'
      );
    } finally {
      if (generation.current === current) {
        operation.current = false;
        setBusy(false);
      }
    }
  }

  const unavailable =
    !token || !identity || !ready || loading || busy;

  return (
    <>
      <Card>
        <View style={styles.row}>
          <Text style={[styles.sectionTitle, { flex: 1 }]}>
            {french ? 'Recherche d’images' : 'Image Retrieval'}
          </Text>

          <Switch
            accessibilityLabel={
              french ? 'Recherche d’images' : 'Image Retrieval'
            }
            accessibilityHint={
              french
                ? 'Autoriser Walklin à mémoriser et rechercher des scènes précédemment capturées.'
                : 'Allow Walklin to remember and search previously captured scenes.'
            }
            value={enabled}
            disabled={unavailable}
            onValueChange={toggle}
            trackColor={{
              false: colors.border,
              true: colors.primarySoft,
            }}
            thumbColor={enabled ? colors.primary : colors.muted}
          />
        </View>

        <Text style={styles.body}>
          {french
            ? 'Autoriser Walklin à mémoriser et rechercher les scènes précédemment capturées.'
            : 'Allow Walklin to remember and search previously captured scenes.'}
        </Text>

        {loading && (
          <Text style={styles.body}>
            {french ? 'Chargement…' : 'Loading…'}
          </Text>
        )}
{a.memoryInitializing && (
  <Text style={styles.body}>
    {french
      ? 'Initialisation de la mémoire…'
      : 'Initializing memory…'}
  </Text>
)}

{!!token && a.memoryRegistrationError && (
  <>
    <Notice
      error
      text={
        french
          ? 'La mémoire est indisponible. Les nouvelles sessions peuvent fonctionner sans mémoire.'
          : 'Memory is unavailable. New sessions can operate without historical memory.'
      }
    />

    <Button
      label={
        french
          ? 'Réessayer la connexion mémoire'
          : 'Retry memory connection'
      }
      onPress={a.retryMemoryRegistration}
      disabled={a.memoryInitializing}
    />
  </>
)}
        {(!token || !identity) && (
          <Text style={styles.body}>
            {french
              ? 'Identité de mémoire indisponible.'
              : 'Memory identity is unavailable.'}
          </Text>
        )}

        {!!token && !!identity && !ready && !loading && (
          <Button
            label={french ? 'Réessayer' : 'Retry'}
            onPress={() => {
              if (settingsAuthenticationRejected) {
                void a.retryMemoryRegistration(true);
              } else {
                setReload(value => value + 1);
              }
            }}
            disabled={busy}
          />
        )}

        {!!error && <Notice text={error} error />}
      </Card>

      <Card>
        <Text
          accessibilityRole="header"
          style={styles.sectionTitle}
        >
          {french ? 'Questions historiques' : 'Historical questions'}
        </Text>

        <Text style={styles.body}>
          {french
            ? 'Posez une question sur une scène précédemment capturée.'
            : 'Ask about a previously captured scene. You do not need to start the camera.'}
        </Text>

        <TextInput
          accessibilityLabel={
            french ? 'Question historique' : 'Historical question'
          }
          value={query}
          onChangeText={setQuery}
          editable={!unavailable && enabled}
          maxLength={500}
          multiline
          placeholder={
            french
              ? 'Où ai-je vu mes clés ?'
              : 'Where did I last see my keys?'
          }
          placeholderTextColor={colors.muted}
          style={styles.input}
        />

        <Button
          label={french ? 'Rechercher' : 'Search history'}
          onPress={() => void ask()}
          disabled={
            unavailable || !enabled || !query.trim()
          }
          busy={busy}
        />

        {!enabled && (
          <Text style={styles.body}>
            {french
              ? 'Activez la recherche d’images dans les réglages.'
              : 'Turn on Image Retrieval in Settings to search.'}
          </Text>
        )}

        {enabled && ready && token && identity && answer && (
          <>
            <Text
              accessibilityRole="header"
              style={styles.sectionTitle}
            >
              {answer.status === 'confirmed'
                ? french
                  ? 'Éléments confirmés'
                  : 'Confirmed evidence'
                : answer.status === 'uncertain'
                  ? french
                    ? 'Résultats incertains'
                    : 'Uncertain results'
                  : french
                    ? 'Aucun élément'
                    : 'No evidence'}
            </Text>

            <Text style={styles.body}>{answer.answer}</Text>

            {answer.results.map(item => (
              <View key={item.frame_id} style={{ gap: 6 }}>
                <Text style={styles.label}>
                  {new Date(item.captured_at).toLocaleString(
                    french ? 'fr-FR' : 'en-US',
                    { timeZone: 'UTC' }
                  )}{' '}
                  UTC
                </Text>

                <Text style={styles.body}>
                  {item.status === 'confirmed'
                    ? french ? 'Confirmé' : 'Confirmed'
                    : item.status === 'uncertain'
                      ? french ? 'Incertain' : 'Uncertain'
                      : french ? 'Aucun élément' : 'No evidence'}
                </Text>

                <Text style={styles.body}>
                  {[
                    ...(item.supporting_ocr_texts ?? []),
                    ...(item.supporting_object_labels ?? []),
                  ].join(' · ') || item.explanation}
                </Text>
              </View>
            ))}
          </>
        )}
      </Card>
    </>
  );
}
