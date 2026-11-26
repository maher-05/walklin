import { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Switch, Text, TextInput, View } from 'react-native';
import aiCopy from '../constants/aiCopy';
import { requestAi, recordingFile, RecordingUnavailableError, validQuestion, type AiAction, type AiResult } from '../services/aiApi';
import { ApiError, isInactiveSessionError, RequestTimeoutError } from '../services/walklinApi';
import { useWalklin } from '../state/AssistantProvider';
import { Button, Card, Notice, styles } from './ui';

const frenchLabels: Record<string, string> = { cup: 'tasse', laptop: 'ordinateur portable', person: 'personne' };
type Copy = typeof aiCopy.English;

function requestError(error: unknown): keyof Copy {
  if (error instanceof RecordingUnavailableError) return 'recordingUnavailable';
  if (error instanceof RequestTimeoutError) return 'timeout';
  if (!(error instanceof ApiError)) return 'failed';
  if (isInactiveSessionError(error)) return 'ended';
  switch (error.code) {
    case 'no_frame':
    case 'stale_frame': return 'frame';
    case 'cloud_consent': return 'consentRequired';
    case 'provider_unavailable': return 'unavailable';
  }
  switch (error.status) {
    case 401: return 'expired';
    case 403: return 'forbidden';
    case 404: return 'unavailable';
    case 413:
    case 415: return 'invalidAudio';
    case 429: return 'busy';
    case 503: return 'unavailable';
    case 504: return 'timeout';
    default: return 'failed';
  }
}

export default function CameraAi({ openRecorder }: { openRecorder: () => void }) {
  const { assistant, preferences } = useWalklin();
  const t = aiCopy[preferences.language];
  const session = assistant.activeSession;
  const device = assistant.pairedDevice;
  return <Card>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{t.title}</Text>
    {assistant.state === 'active' && session && device?.device_id === session.device_id
      ? <SessionAi key={session.session_id} sessionId={session.session_id} token={device.access_token} language={session.language} openRecorder={openRecorder} />
      : <Text style={styles.body}>{t.inactive}</Text>}
  </Card>;
}

function SessionAi({ sessionId, token, language, openRecorder }: {
  sessionId: string; token: string; language: string; openRecorder: () => void;
}) {
  const { assistant, preferences } = useWalklin();
  const t = aiCopy[preferences.language];
  const [question, setQuestion] = useState('');
  const [consent, setConsent] = useState(false);
  const cloudConsent = useRef(false);
  const [pending, setPending] = useState<AiAction['kind'] | null>(null);
  const [result, setResult] = useState<AiResult | null>(null);
  const [error, setError] = useState<keyof Copy | null>(null);
  const [retry, setRetry] = useState<AiAction | null>(null);
  const flight = useRef<AbortController | null>(null);
  const uri = assistant.audio.recordingUri;
  const audioBusy = assistant.audio.recordingBusy || assistant.audio.recorderState.isRecording;

  useLayoutEffect(() => {
    const abort = () => {
      flight.current?.abort();
      flight.current = null;
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      abort();
      setPending(null);
      setResult(null);
      setRetry(null);
      cloudConsent.current = false;
      setConsent(false);
    });
    return () => { abort(); subscription.remove(); };
  }, [sessionId, token]);

  async function submit(action: AiAction) {
    if (flight.current || !assistant.ownsActiveCamera(sessionId, token)) return;
    const controller = new AbortController();
    flight.current = controller;
    setPending(action.kind);
    setResult(null);
    setError(null);
    setRetry(null);
    cloudConsent.current = false;
    setConsent(false);
    const current = () => flight.current === controller && assistant.ownsActiveCamera(sessionId, token);
    try {
      const next = await requestAi(sessionId, token, action, controller.signal);
      if (!current()) return;
      setResult(next);
      if (next.kind === 'ocr' && next.text.trim()) assistant.readRecognizedText(next.text, next.language);
    } catch (cause) {
      if (!current()) return;
      const message = requestError(cause);
      if (message === 'expired') assistant.invalidateAuthentication();
      else if (message === 'ended') assistant.acknowledgeEndedSession(sessionId, token, t.ended);
      else {
        setError(message);
        if (['frame', 'failed', 'timeout', 'busy', 'unavailable'].includes(message) && action.kind !== 'visual-questions') setRetry(action);
      }
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setPending(null);
      }
    }
  }

  function cancel() {
    flight.current?.abort();
    flight.current = null;
    setPending(null);
    setError('cancelled');
  }

  const busy = pending !== null;
  const prompts = aiCopy[language === 'fr' ? 'French' : 'English'];
  const percent = new Intl.NumberFormat(preferences.language === 'French' ? 'fr' : 'en', {
    style: 'percent', maximumFractionDigits: 1,
  });
  return <>
    <Button label={t.ocr} variant="secondary" disabled={busy} onPress={() => void submit({ kind: 'ocr' })} />
    <Button label={t.objects} variant="secondary" disabled={busy} onPress={() => void submit({ kind: 'objects' })} />
    <Button label={t.describe} variant="secondary" disabled={busy} onPress={() => void submit({ kind: 'questions', question: prompts.describePrompt })} />
    <TextInput style={styles.input} accessibilityLabel={t.question} placeholder={t.question}
      placeholderTextColor={styles.body.color} value={question} onChangeText={value => { setQuestion(value); setRetry(null); }} editable={!busy} multiline />
    <Button label={t.questions} variant="secondary" disabled={busy || !validQuestion(question)}
      onPress={() => void submit({ kind: 'questions', question })} />
    <View style={styles.row}>
      <Text style={[styles.body, { flex: 1 }]}>{t.cloud}</Text>
      <Switch accessibilityLabel={t.cloudLabel} disabled={busy} value={consent} onValueChange={value => {
        if (flight.current) return;
        cloudConsent.current = value;
        setConsent(value);
      }} />
    </View>
    <Button label={t['visual-questions']} variant="secondary" disabled={busy || !validQuestion(question)}
      onPress={() => void submit({ kind: 'visual-questions', question, cloudConsent: cloudConsent.current })} />
    <Button label={t.describeScene} variant="secondary" disabled={busy}
      onPress={() => void submit({ kind: 'visual-questions', question: prompts.scenePrompt, cloudConsent: cloudConsent.current })} />
    <Text style={styles.body}>{uri && !recordingFile(uri) ? t.audioFormat : t.record}</Text>
    <Button label={t.openRecorder} variant="secondary" onPress={openRecorder} />
    <Button label={t.transcribe} variant="secondary" disabled={busy || audioBusy || !uri || !recordingFile(uri)}
      onPress={() => { if (uri) void submit({ kind: 'transcribe', uri }); }} />
    {pending && <>
      <Notice text={`${t[pending]} · ${t.processing}`} />
      <Button label={t.cancel} variant="secondary" onPress={cancel} />
    </>}
    {error && <Notice text={t[error]} error={error !== 'cancelled'} />}
    {retry && <Button label={t.retry} variant="secondary"
      disabled={retry.kind === 'transcribe' && (audioBusy || retry.uri !== uri)} onPress={() => void submit(retry)} />}
    {result?.kind === 'objects' && <>
      <Notice text={result.detections.length ? t.objects : t.noObjects} />
      {result.detections.map(({ label, confidence }, index) => <Text key={index} style={styles.body}>
        {preferences.language === 'French' && Object.prototype.hasOwnProperty.call(frenchLabels, label) ? frenchLabels[label] : label}
        {' · '}{percent.format(confidence)} {t.confidence}
      </Text>)}
    </>}
    {result && result.kind !== 'objects' && <>
      <Text selectable accessibilityLiveRegion="polite" style={styles.body}>
        {result.text.trim() || (result.kind === 'ocr' ? t.noText : result.kind === 'transcribe' ? t.noSpeech : t.noAnswer)}
      </Text>
      {result.kind === 'visual-questions' && <Text style={styles.body}>{result.cloudUsed ? `${t.cloudUsed} ` : ''}{t.visualLimit}</Text>}
      {result.kind === 'transcribe' && result.text.trim() !== '' &&
        <Button label={t.useTranscript} variant="secondary" onPress={() => setQuestion(result.text.trim())} />}
    </>}
  </>;
}
