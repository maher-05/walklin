import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWalklin } from '../state/AssistantProvider';
import { Badge, Button, Card, Heading, Notice, styles } from './ui';
import copy from '../constants/copy';
import colors from '../constants/colors';

export default function LocalTools({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { preferences: p, assistant: a, questions: q } = useWalklin();
  const t = copy[p.language];
  const audio = a.audio;
  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Heading eyebrow="WALKLIN / LOCAL" title={t.tools} />
          <Card><View style={styles.row}><Text style={styles.sectionTitle}>{t.recording}</Text><Badge label={audio.recorderState.isRecording ? t.micOn : t.micOff} tone={audio.recorderState.isRecording ? 'danger' : 'muted'} /></View><Text style={styles.body}>{t.recordingHint}</Text>
            <Button label={audio.recorderState.isRecording ? t.stopRecording : t.startRecording} variant={audio.recorderState.isRecording ? 'danger' : 'primary'} busy={audio.recordingBusy} disabled={a.isStarting} onPress={() => { void (audio.recorderState.isRecording ? audio.stopRecording() : audio.startRecording()); }} />
            {audio.recordingUri && !audio.recorderState.isRecording && <Button label={audio.playerStatus.playing ? t.pause : t.play} variant="secondary" onPress={audio.togglePlayback} />}
          </Card>
          <Card><Text style={styles.sectionTitle}>{t.questions}</Text><Text style={styles.body}>{t.questionsHint}</Text>
            {!q.loaded ? <Text style={styles.body}>{t.loading}</Text> : q.items.length === 0 ? <Text style={styles.body}>{t.noQuestions}</Text> : q.items.map(item => <View key={item.id} style={{ borderLeftWidth: 2, borderLeftColor: colors.primary, paddingLeft: 12, gap: 5 }}><Text selectable style={styles.label}>{item.text}</Text><Text style={styles.body}>{new Date(item.createdAt).toLocaleString(p.language === 'French' ? 'fr-FR' : 'en-US')}</Text></View>)}
            <TextInput accessibilityLabel={t.questionPlaceholder} value={q.text} onChangeText={q.setText} multiline maxLength={500} placeholder={t.questionPlaceholder} placeholderTextColor={colors.dim} style={[styles.input, { minHeight: 100, textAlignVertical: 'top' }]} />
            <Button label={t.saveQuestion} onPress={() => { void q.save(); }} busy={q.busy} disabled={!q.text.trim() || !q.loaded} />
            {!!q.items.length && <Button label={t.clearQuestions} variant="secondary" onPress={q.clear} disabled={q.busy} />}
            {q.message && <Notice text={t[q.message]} error={q.message === 'storageError'} />}
          </Card>
          <Button label={t.close} variant="secondary" onPress={onClose} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
