import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Heading, Notice, styles } from './ui';
import copy from '../constants/copy';
import colors from '../constants/colors';
import { replayLastSpeech, stopSpeaking } from '../services/speechService';

export default function LocalTools({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { preferences: p, assistant: a, questions: q } = useWalklin();
  const t = copy[p.language];
  const audio = a.audio;
  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Heading eyebrow="WALKLIN / LOCAL" title={t.tools} />
          <Card><View style={styles.row}><Text style={styles.sectionTitle}>{t.recording}</Text><Badge label={audio.recorderState.isRecording ? t.micOn : t.micOff} tone={audio.recorderState.isRecording ? 'danger' : 'muted'} /></View><Text style={styles.body}>{t.recordingHint}</Text><Text style={styles.label}>{Math.floor(audio.recorderState.durationMillis / 1000)} / 120 s</Text>
            <Button label={audio.recorderState.isRecording ? t.stopRecording : t.startRecording} variant={audio.recorderState.isRecording ? 'danger' : 'primary'} busy={audio.recordingBusy} disabled={a.isStarting} onPress={() => { void (audio.recorderState.isRecording ? audio.stopRecording() : audio.startRecording()); }} />
            {audio.recordingUri && !audio.recorderState.isRecording && <Button label={audio.playerStatus.playing ? t.pause : t.play} variant="secondary" onPress={() => { void audio.togglePlayback(); }} />}
            {audio.recordingUri && <Button label={p.language === 'French' ? 'Arrêter la lecture' : 'Stop playback'} variant="secondary" onPress={audio.stopPlayback} />}
          </Card>
          <Card><Text style={styles.sectionTitle}>{t.questions}</Text><Text style={styles.body}>{p.language === 'French' ? 'Brouillons locaux : aucun envoi à une IA.' : 'Local drafts: never submitted to AI.'}</Text><Text style={styles.body}>{t.questionsHint}</Text>
            {!q.loaded ? <Text style={styles.body}>{t.loading}</Text> : q.items.length === 0 ? <Text style={styles.body}>{t.noQuestions}</Text> : q.items.map(item => <View key={item.id} style={{ borderLeftWidth: 2, borderLeftColor: colors.primary, paddingLeft: 12, gap: 5 }}><Text selectable style={styles.label}>{item.text}</Text><Text style={styles.body}>{new Date(item.createdAt).toLocaleString(p.language === 'French' ? 'fr-FR' : 'en-US')}</Text><Button label={p.language === 'French' ? 'Modifier' : 'Edit'} variant="secondary" disabled={q.busy} onPress={() => q.edit(item)} /><Button label={p.language === 'French' ? 'Supprimer' : 'Delete'} variant="secondary" disabled={q.busy} onPress={() => { void q.remove(item.id); }} /></View>)}
            <TextInput accessibilityLabel={t.questionPlaceholder} value={q.text} editable={!q.busy} onChangeText={q.setText} multiline maxLength={500} placeholder={t.questionPlaceholder} placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 100, textAlignVertical: 'top' }]} />
            <Button label={t.saveQuestion} onPress={() => { void q.save(); }} busy={q.busy} disabled={!q.text.trim() || !q.loaded} />
            {q.editingId && <Button label={t.cancel} variant="secondary" onPress={q.cancelEdit} disabled={q.busy} />}
            {!!q.items.length && <Button label={t.clearQuestions} variant="secondary" onPress={q.clear} disabled={q.busy} />}
            {q.message && <Notice text={t[q.message]} error={q.message === 'storageError'} />}
          </Card>
          <Button label={p.language === 'French' ? 'Répéter le dernier message vocal' : 'Replay last spoken message'} variant="secondary" disabled={audio.recorderState.isRecording || audio.recordingBusy} onPress={() => { audio.audioPlayer.pause(); void replayLastSpeech(); }} />
          <Button label={p.language === 'French' ? 'Arrêter la voix' : 'Stop speech'} variant="secondary" onPress={() => { void stopSpeaking(); }} />
          <Button label={t.close} variant="secondary" onPress={onClose} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
