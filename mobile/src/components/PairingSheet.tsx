import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWalklin } from '../state/AssistantProvider';
import { Button, Heading, Notice, styles } from './ui';
import copy from '../constants/copy';
import colors from '../constants/colors';

export default function PairingSheet() {
  const { assistant: a, preferences } = useWalklin();
  const t = copy[preferences.language];
  return <Modal visible={a.pairingModalVisible} animationType="slide" onRequestClose={() => a.setPairingModalVisible(false)}>
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={[styles.content, { flexGrow: 1, justifyContent: 'center' }]} keyboardShouldPersistTaps="handled">
          <Heading eyebrow="WALKLIN / 01" title={t.pairPhone} description={t.pairHelp} />
          <View style={styles.card}>
            <Text style={styles.label}>{t.pairCode}</Text>
            <TextInput accessibilityLabel={t.pairCode} value={a.pairingCode} onChangeText={value => a.setPairingCode(value.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad" maxLength={6} autoComplete="off" editable={!a.pairingBusy} placeholder="000000" placeholderTextColor={colors.dim}
              style={[styles.input, { textAlign: 'center', fontSize: 30, letterSpacing: 6 }]} />
            <Button label={t.pairAction} onPress={() => { void a.handlePairDevice(); }} busy={a.pairingBusy} disabled={!/^\d{6}$/.test(a.pairingCode)} />
          </View>
          {a.sessionError && <Notice text={a.sessionError} error />}
          <Button label={t.close} variant="secondary" onPress={() => a.setPairingModalVisible(false)} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
