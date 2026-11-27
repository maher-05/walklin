import { useEffect, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, KeyboardAvoidingView, Linking, Modal, Platform, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Heading, Notice, styles } from './ui';
import copy from '../constants/copy';
import colors from '../constants/colors';
import { replayLastSpeech, speak, stopSpeaking } from '../services/speechService';

function RecordingIndicator({ active }: { active: boolean }) {
  const [scale] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive) setReduceMotion(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { alive = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!active || reduceMotion) { scale.setValue(1); return; }
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(scale, { toValue: 1.25, duration: 600, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 600, useNativeDriver: true }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [active, reduceMotion, scale]);
  return <Animated.View accessible={false} style={{
    width: 14, height: 14, borderRadius: 7, backgroundColor: active ? colors.primary : colors.dim,
    transform: [{ scale }],
  }} />;
}

export default function LocalTools({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { preferences: p, assistant: a, questions: q } = useWalklin();
  const t = copy[p.language];
  const audio = a.audio;
  const visualAnswer = a.visualAnswer;
  const cancelAiRequests = a.cancelAiRequests;
  const [cloudConsentFor, setCloudConsentFor] = useState<string | null>(null);
  const sessionId = a.activeSession?.session_id;
  const cloudConsent = !!sessionId && cloudConsentFor === sessionId;
  const [questionText, setQuestionText] = useState('');
  const { pausePlayback, cancelRecording } = audio;
  const close = () => {
    void cancelRecording();
    cancelAiRequests?.();
    void stopSpeaking();
    pausePlayback();
    setCloudConsentFor(null);
    setQuestionText('');
    onClose();
  };
  useEffect(() => () => {
    void cancelRecording();
    cancelAiRequests?.();
    void stopSpeaking();
    pausePlayback();
  }, [cancelAiRequests, pausePlayback, cancelRecording]);
  useEffect(() => {
    if (!visualAnswer || !p.voiceFeedbackEnabled) return;
    void speak(visualAnswer.answer, visualAnswer.language.toLowerCase().startsWith('fr') ? 'french' : 'english');
  }, [visualAnswer, p.voiceFeedbackEnabled]);
  const voiceStatus = {
    idle: t.voiceIdle,
    requestingPermission: t.permissionRequest,
    listening: t.listening,
    processing: t.finalizingRecording,
    speaking: t.speaking,
    completed: t.recordingCompleted,
    error: audio.audioError ? t[audio.audioError] : t.audioError,
    cancelled: t.recordingCancelled,
  }[audio.voiceState];
  const hasActiveRecording = audio.voiceState === 'requestingPermission' || audio.voiceState === 'listening' || audio.voiceState === 'processing';
  const recordingActive = audio.recorderState.isRecording || audio.voiceState === 'listening';
  const elapsedSeconds = Math.floor(audio.recorderState.durationMillis / 1000);
  const durationLabel = `${Math.floor(elapsedSeconds / 60).toString().padStart(2, '0')}:${String(elapsedSeconds % 60).padStart(2, '0')} / 02:00`;
  return <Modal visible={visible} animationType="slide" onRequestClose={close}>
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Heading eyebrow="WALKLIN / LOCAL" title={t.tools} />
          <Card>
            <View style={styles.row}>
              <Text style={styles.sectionTitle}>{t.recording}</Text>
              <View style={[styles.row, { flexWrap: 'nowrap' }]}><RecordingIndicator active={audio.voiceState === 'listening'} /><Badge label={audio.recorderState.isRecording ? t.micOn : t.micOff} tone={audio.recorderState.isRecording ? 'danger' : 'muted'} /></View>
            </View>
            <Text style={styles.body}>{t.recordingHint}</Text>
            <Text accessibilityLabel={`${t.duration}: ${durationLabel}`} style={styles.label}>{durationLabel}</Text>
            <View accessibilityLiveRegion="polite" style={styles.row}>
              {audio.voiceState === 'processing' && <ActivityIndicator color={colors.primary} />}
              {audio.voiceState !== 'error' && <Text style={[styles.body, { flex: 1 }]}>{voiceStatus}</Text>}
            </View>
            {audio.voiceState === 'error' && <Notice text={audio.audioError ? t[audio.audioError] : t.audioError} error />}
            {audio.voiceState === 'completed' && <Notice text={t.recordingReady} />}
            {audio.micPermission === false && <><Button label={t.allowMicrophone} variant="secondary" busy={audio.recordingBusy} onPress={() => { void audio.requestMicPermission(); }} /><Button label={t.openSettings} variant="secondary" onPress={() => { void Linking.openSettings().catch(() => {}); }} /></>}
            <Button label={recordingActive ? t.stopRecording : t.startRecording} variant={recordingActive ? 'danger' : 'primary'} busy={audio.recordingBusy && !recordingActive} disabled={a.isStarting} onPress={() => { void (recordingActive ? audio.stopRecording() : audio.startRecording()); }} />
            {hasActiveRecording && <Button label={t.cancelRecording} variant="secondary" onPress={() => { void audio.cancelRecording(); }} />}
            {audio.recordingUri && !audio.recorderState.isRecording && <Button label={audio.playerStatus.playing ? t.pause : t.play} variant="secondary" onPress={() => { void audio.togglePlayback(); }} />}
            {audio.recordingUri && <Button label={t.stopPlayback} variant="secondary" onPress={audio.stopPlayback} />}
            {audio.recordingUri && !audio.recorderState.isRecording && <Button label={a.transcribing ? t.transcribing : t.transcribe} busy={a.transcribing} disabled={a.transcribing || !a.activeSession} onPress={() => { void a.transcribeCurrentRecording(audio.recordingUri!).catch(() => {}); }} />}
            {a.transcriptionError && <Notice text={a.transcriptionError} error />}
            {(a.transcriptionText || a.transcribing) && <>
              <Text style={styles.label}>{t.transcript}</Text>
              <TextInput accessibilityLabel={t.transcript} value={a.transcriptionText} onChangeText={a.setTranscriptionText} multiline maxLength={500} placeholder={t.transcriptPlaceholder} placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 90, textAlignVertical: 'top' }]} />
              {!!a.transcriptionLanguage && <Text style={styles.body}>{t.detectedLanguage}: {a.transcriptionLanguage.toUpperCase()} {a.transcriptionMeta ? `· ${a.transcriptionMeta.processing_ms} ms` : ''}</Text>}
            </>}
          </Card>
          <Card>
            <Text style={styles.sectionTitle}>{t.visualQuestion}</Text>
            <Text style={styles.body}>{t.visualQuestionHint}</Text>
            <TextInput accessibilityLabel={t.questionPlaceholder} value={questionText || a.transcriptionText} onChangeText={setQuestionText} multiline maxLength={500} placeholder={t.questionPlaceholder} placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 90, textAlignVertical: 'top' }]} />
            <View style={[styles.row, { alignItems: 'center' }]}><Switch accessibilityLabel={t.cloudConsent} value={cloudConsent} disabled={!sessionId} onValueChange={value => setCloudConsentFor(value ? sessionId ?? null : null)} /><Text style={[styles.body, { flex: 1 }]}>{t.cloudConsent}</Text></View>
            <Button label={a.askingVisualQuestion ? t.asking : t.askVisualQuestion} busy={a.askingVisualQuestion} disabled={!a.activeSession || !(questionText || a.transcriptionText).trim() || a.askingVisualQuestion} onPress={() => { setCloudConsentFor(null); void a.submitVisualQuestion(questionText || a.transcriptionText, cloudConsent).catch(() => {}); }} />
            {a.visualError && <Notice text={a.visualError} error />}
            {a.visualAnswer && <><Text style={styles.label}>{t.answer}</Text><Text selectable style={styles.body}>{a.visualAnswer.answer}</Text><Text style={styles.body}>{a.visualAnswer.provider} · {a.visualAnswer.model} · {a.visualAnswer.processing_ms} ms</Text><Button label={t.speakAnswer} variant="secondary" disabled={a.speechStatus === 'speaking'} onPress={() => { void speak(a.visualAnswer!.answer, a.visualAnswer!.language.toLowerCase().startsWith('fr') ? 'french' : 'english'); }} /></>}
            <Text style={styles.body}>{t.cloudConsentHint}</Text>
          </Card>
          <Card><Text style={styles.sectionTitle}>{t.questions}</Text><Text style={styles.body}>{p.language === 'French' ? 'Brouillons locaux : aucun envoi à une IA.' : 'Local drafts: never submitted to AI.'}</Text><Text style={styles.body}>{t.questionsHint}</Text>
            {!q.loaded ? <Text style={styles.body}>{t.loading}</Text> : q.items.length === 0 ? <Text style={styles.body}>{t.noQuestions}</Text> : q.items.map(item => <View key={item.id} style={{ borderLeftWidth: 2, borderLeftColor: colors.primary, paddingLeft: 12, gap: 5 }}><Text selectable style={styles.label}>{item.text}</Text><Text style={styles.body}>{new Date(item.createdAt).toLocaleString(p.language === 'French' ? 'fr-FR' : 'en-US')}</Text><Button label={p.language === 'French' ? 'Modifier' : 'Edit'} variant="secondary" disabled={q.busy} onPress={() => q.edit(item)} /><Button label={p.language === 'French' ? 'Supprimer' : 'Delete'} variant="secondary" disabled={q.busy} onPress={() => { void q.remove(item.id); }} /></View>)}
            <TextInput accessibilityLabel={t.questionPlaceholder} value={q.text} editable={!q.busy} onChangeText={q.setText} multiline maxLength={500} placeholder={t.questionPlaceholder} placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 100, textAlignVertical: 'top' }]} />
            <Button label={t.saveQuestion} onPress={() => { void q.save(); }} busy={q.busy} disabled={!q.text.trim() || !q.loaded} />
            {q.editingId && <Button label={t.cancel} variant="secondary" onPress={q.cancelEdit} disabled={q.busy} />}
            {!!q.items.length && <Button label={t.clearQuestions} variant="secondary" onPress={q.clear} disabled={q.busy} />}
            {q.message && <Notice text={t[q.message]} error={q.message === 'storageError'} />}
          </Card>
          <Card>
            <Text style={styles.sectionTitle}>{t.voicePlayback}</Text>
            <Text style={styles.body}>{t.speechPlaybackHint}</Text>
            <View accessibilityLiveRegion="polite"><Badge label={a.speechStatus === 'speaking' ? t.speaking : t.speechIdle} tone={a.speechStatus === 'speaking' ? 'success' : 'muted'} /></View>
            <Button label={t.replaySpeech} variant="secondary" disabled={audio.recorderState.isRecording || audio.recordingBusy || audio.playerStatus.playing} onPress={() => { audio.pausePlayback(); void replayLastSpeech(); }} />
            <Button label={t.stopSpeech} variant="secondary" disabled={a.speechStatus !== 'speaking'} onPress={() => { void stopSpeaking(); }} />
            {(a.speechStatus === 'error' || a.speechStatus === 'unavailable') && <Notice text={t.voiceUnavailable} error={a.speechStatus === 'error'} />}
          </Card>
          <Button label={t.close} variant="secondary" onPress={close} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
