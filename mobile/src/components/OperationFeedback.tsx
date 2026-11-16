import { ActivityIndicator, Text } from 'react-native';
import type { Language } from '../types/assistant';
import { Button, Card, Notice, styles } from './ui';
import colors from '../constants/colors';

/** Presentation states only, NOT an API response schema. No production caller yet. */
export type OperationStatus = 'idle' | 'waiting' | 'processing' | 'completed' | 'failed' | 'cancelled';
type Props = {
  status: OperationStatus;
  language: Language;
  message: string;
  text?: string;
  onRetry?: () => void;
  onCancel?: () => void;
  onRead?: () => void;
  onStopSpeech?: () => void;
  speaking?: boolean;
};
const labels = {
  English: { waiting: 'Waiting', processing: 'Processing', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', retry: 'Retry', cancel: 'Cancel', read: 'Read text aloud', stop: 'Stop speech' },
  French: { waiting: 'En attente', processing: 'Traitement en cours', completed: 'Terminé', failed: 'Échec', cancelled: 'Annulé', retry: 'Réessayer', cancel: 'Annuler', read: 'Lire le texte à voix haute', stop: 'Arrêter la voix' },
};

/** Caller owns real content, authorization, cancellation and speech/media conflicts. */
export default function OperationFeedback({ status, language, message, text, onRetry, onCancel, onRead, onStopSpeech, speaking = false }: Props) {
  if (status === 'idle') return null;
  const t = labels[language];
  const busy = status === 'waiting' || status === 'processing';
  return <Card>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{t[status]}</Text>
    {busy && <ActivityIndicator color={colors.primary} accessibilityLabel={t[status]} />}
    <Notice text={message} error={status === 'failed'} />
    {status === 'completed' && !!text && <Text selectable style={styles.body}>{text}</Text>}
    {busy && onCancel && <Button label={t.cancel} variant="secondary" onPress={onCancel} />}
    {status === 'failed' && onRetry && <Button label={t.retry} onPress={onRetry} />}
    {status === 'completed' && !!text && onRead && <Button label={t.read} variant="secondary" onPress={onRead} disabled={speaking} />}
    {speaking && onStopSpeech && <Button label={t.stop} variant="secondary" onPress={onStopSpeech} />}
  </Card>;
}
