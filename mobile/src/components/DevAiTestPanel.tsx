import { useEffect, useRef, useState } from 'react';
import { Switch, Text, TextInput, View } from 'react-native';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Notice, styles } from './ui';
import colors from '../constants/colors';
import { ApiError, RequestTimeoutError } from '../services/walklinApi';
import type { GroundedQuestionResponse, ObjectsResponse, OCRResponse, TranscriptionResponse, VisualQuestionResponse, MultimediaSearchResponse } from '../services/walklinApi';

type BusyAction = 'ocr' | 'objects' | 'question' | 'visual' | 'transcribe' | 'memory' | null;

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const messages: Record<number, string> = {
      401: 'Authentication expired. Pair the phone again.',
      403: 'This session is not authorized for memory search.',
      404: 'The session was not found or its authorization is no longer valid.',
      409: 'No fresh camera frame is available, or the session ended.',
      429: 'The selected AI engine is busy. Wait and retry.',
      502: 'The AI engine reported an inference failure.',
      503: 'The AI engine is unavailable. Check that its worker is running.',
      504: 'The AI engine timed out. Retry after it finishes its current work.',
    };
    return messages[error.status] ?? `Development AI request failed (HTTP ${error.status}).`;
  }
  if (error instanceof RequestTimeoutError) return 'Memory search timed out. Retry when the backend is responsive.';
  if (error instanceof Error) return error.message;
  return 'Development AI request failed. Check the backend and worker status.';
}

function ResultMeta({ timestamp, processingMs }: { timestamp?: string; processingMs?: number }) {
  return <Text style={styles.body}>
    {timestamp ? `Frame: ${new Date(timestamp).toLocaleTimeString()} · ` : ''}
    {processingMs === undefined ? '' : `${processingMs} ms`}
  </Text>;
}

/** Development-only probes for the frame already buffered by the active WebRTC session. */
export default function DevAiTestPanel() {
  const { assistant: a, preferences } = useWalklin();
  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState('What objects do you see?');
  const [cloudConsent, setCloudConsent] = useState(false);
  const [ocr, setOcr] = useState<OCRResponse | null>(null);
  const [objects, setObjects] = useState<ObjectsResponse | null>(null);
  const [grounded, setGrounded] = useState<GroundedQuestionResponse | null>(null);
  const [visual, setVisual] = useState<VisualQuestionResponse | null>(null);
  const [transcription, setTranscription] = useState<TranscriptionResponse | null>(null);
  const [memoryQuery, setMemoryQuery] = useState('Where did I see my laptop?');
  const [memory, setMemory] = useState<MultimediaSearchResponse | null>(null);
  const generation = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    generation.current += 1;
    abortRef.current?.abort();
  }, []);

  if (!__DEV__) return null;

  const sessionReady = Boolean(a.activeSession && a.isActive);
  const begin = (action: Exclude<BusyAction, null>) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestGeneration = ++generation.current;
    setBusy(action);
    setError(null);
    return { controller, requestGeneration };
  };
  const finish = (requestGeneration: number) => {
    if (generation.current === requestGeneration) setBusy(null);
  };
  const run = async <T,>(action: Exclude<BusyAction, null>, request: (signal: AbortSignal) => Promise<T>, save: (value: T) => void) => {
    const { controller, requestGeneration } = begin(action);
    try {
      const result = await request(controller.signal);
      if (generation.current === requestGeneration && !controller.signal.aborted) save(result);
    } catch (requestError) {
      if (generation.current === requestGeneration && !controller.signal.aborted) setError(errorText(requestError));
    } finally {
      finish(requestGeneration);
    }
  };

  const runTranscription = async () => {
    if (!a.audio.recordingUri) {
      setError('Record and stop a voice clip first. No audio is sent automatically.');
      return;
    }
    await run('transcribe', signal => a.transcribeCurrentRecording(a.audio.recordingUri!, signal), result => {
      if (result) setTranscription(result);
    });
  };

  return <Card style={{ borderColor: colors.warning }}>
    <View style={styles.row}>
      <Text style={styles.sectionTitle}>Development AI Tests</Text>
      <Badge label={sessionReady ? 'active session' : 'start camera session'} tone={sessionReady ? 'success' : 'warning'} />
    </View>
    <Text style={styles.body}>These controls use the latest frame buffered from Samsung WebRTC. They are available only in development builds.</Text>
    {!sessionReady && <Notice text="Start the authenticated assistant session before testing OCR, YOLO, questions, or Gemini." error />}
    <View style={styles.row}>
      <Button label="Run OCR" busy={busy === 'ocr'} disabled={!sessionReady || busy !== null} onPress={() => { void run('ocr', a.runDevOcr, setOcr); }} />
      <Button label="Run YOLO" busy={busy === 'objects'} disabled={!sessionReady || busy !== null} onPress={() => { void run('objects', a.runDevObjects, setObjects); }} />
    </View>
    {ocr && <View><Text style={styles.label}>OCR: {ocr.text || '(no text)'}</Text><Text style={styles.body}>{ocr.language.toUpperCase()} · {ocr.status}</Text><ResultMeta timestamp={ocr.source_frame_captured_at} processingMs={ocr.processing_ms} /></View>}
    {objects && <View><Text style={styles.label}>YOLO: {objects.model} ({objects.detections.length})</Text>{objects.detections.map((item, index) => <Text key={`${item.label}-${index}`} style={styles.body}>{item.label} · {(item.confidence * 100).toFixed(1)}% · [{item.bbox_xyxy.join(', ')}]</Text>)}<ResultMeta timestamp={objects.source_frame_captured_at} processingMs={objects.processing_ms} /></View>}
    <TextInput accessibilityLabel="Grounded question" value={question} onChangeText={setQuestion} multiline maxLength={300} placeholder="Ask about detected text or objects" placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 64, textAlignVertical: 'top' }]} />
    <Button label="Run grounded question" busy={busy === 'question'} disabled={!sessionReady || busy !== null || !question.trim()} onPress={() => { void run('question', signal => a.runDevQuestion(question, signal), setGrounded); }} />
    {grounded && <View><Text style={styles.label}>{grounded.answer}</Text><Text style={styles.body}>{grounded.capability} · uncertainty: {grounded.uncertainty}</Text>{grounded.ocr_text && <Text style={styles.body}>OCR evidence: {grounded.ocr_text}</Text>}<ResultMeta timestamp={grounded.source_frame_captured_at} processingMs={grounded.processing_ms} /></View>}
    {grounded?.detections?.length ? <View><Text style={styles.body}>Object evidence:</Text>{grounded.detections.map((item, index) => <Text key={`${item.label}-${index}`} style={styles.body}>{String(item.label ?? 'object')} · {(Number(item.confidence ?? 0) * 100).toFixed(1)}% · [{Array.isArray(item.bbox_xyxy) ? item.bbox_xyxy.join(', ') : 'no box'}]</Text>)}</View> : null}
    <View style={[styles.row, { alignItems: 'center' }]}><Switch accessibilityLabel="Allow cloud visual consent" value={cloudConsent} onValueChange={setCloudConsent} /><Text style={[styles.body, { flex: 1 }]}>Allow this request to share one camera frame with the configured cloud visual model.</Text></View>
    <Button label="Ask Walklin (Gemini-first)" busy={busy === 'visual'} disabled={!sessionReady || busy !== null || !question.trim()} onPress={() => { void run('visual', signal => a.submitVisualQuestion(question, cloudConsent, signal), setVisual).finally(() => setCloudConsent(false)); }} />
    {visual && <View><Text style={styles.label}>{visual.answer}</Text><Text style={styles.body}>{visual.provider} · {visual.model} · cloud used: {visual.cloud_used ? 'yes' : 'no'} · fallback: {visual.fallback_used ? (visual.fallback_reason ?? 'yes') : 'no'}</Text>{visual.uncertainty && <Text style={styles.body}>Uncertainty: {visual.uncertainty}</Text>}{visual.ocr_text && <Text style={styles.body}>OCR evidence: {visual.ocr_text}</Text>}<ResultMeta timestamp={visual.source_frame_captured_at} processingMs={visual.processing_ms} /></View>}
    <Button label="Transcribe completed recording" busy={busy === 'transcribe'} disabled={!sessionReady || busy !== null || !a.audio.recordingUri || a.audio.recorderState.isRecording} onPress={() => { void runTranscription(); }} />
    {transcription && <View><Text style={styles.label}>{transcription.text || '(no speech detected)'}</Text><Text style={styles.body}>{transcription.language.toUpperCase()} · {transcription.model}</Text><Text style={styles.body}>{transcription.processing_ms} ms</Text></View>}
    <TextInput accessibilityLabel="Search multimedia memory" value={memoryQuery} onChangeText={setMemoryQuery} maxLength={300} placeholder="Search analyzed frames" placeholderTextColor={colors.dim} style={styles.input} />
    <Button label="Search Memory" busy={busy === 'memory'} disabled={!sessionReady || busy !== null || !memoryQuery.trim()} onPress={() => { void run('memory', signal => a.runDevMemorySearch(memoryQuery, signal), setMemory); }} />
    {memory && <View>
      <Text style={styles.label}>Memory: {memory.status}</Text>
      <Text style={styles.body}>{memory.explanation}</Text>
      {memory.results.length === 0 && <Text style={styles.body}>No candidate frames were returned.</Text>}
      {memory.results.map(candidate => <View key={`${candidate.frame_id}-${candidate.captured_at}`}>
        <Text style={styles.label}>Frame {candidate.frame_id} · {candidate.status} · verified: {candidate.verified ? 'yes' : 'no'}</Text>
        <Text style={styles.body}>Semantic similarity: {candidate.semantic_similarity === null ? 'n/a' : candidate.semantic_similarity.toFixed(3)} · score: {candidate.combined_score.toFixed(3)}</Text>
        {candidate.supporting_object_labels.length > 0 && <Text style={styles.body}>YOLO evidence: {candidate.supporting_object_labels.join(', ')}</Text>}
        {candidate.supporting_ocr_texts.length > 0 && <Text style={styles.body}>OCR evidence: {candidate.supporting_ocr_texts.join(' | ')}</Text>}
        {candidate.yolo_evidence.length > 0 && <Text style={styles.body}>YOLO details: {candidate.yolo_evidence.map(item => `${item.label ?? 'object'} (${item.confidence == null ? 'n/a' : `${(item.confidence * 100).toFixed(1)}%`})`).join(', ')}</Text>}
        {candidate.ocr_evidence.length > 0 && <Text style={styles.body}>OCR details: {candidate.ocr_evidence.map(item => `${item.text ?? 'text'} (${item.confidence == null ? 'n/a' : `${(item.confidence * 100).toFixed(1)}%`})`).join(' | ')}</Text>}
        <Text style={styles.body}>{candidate.explanation}</Text>
      </View>)}
    </View>}
    {error && <Notice text={error} error />}
    <Text style={styles.body}>Session: {a.activeSession?.session_id ?? 'none'} · language: {preferences.language}</Text>
  </Card>;
}
