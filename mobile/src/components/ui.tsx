import type { ComponentRef, ReactNode, Ref } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '../constants/theme';

const c = theme.colors;
export function Screen({ children, scroll = true, scrollRef }: { children: ReactNode; scroll?: boolean; scrollRef?: Ref<ComponentRef<typeof ScrollView>> }) {
  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {scroll ? <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>{children}</ScrollView> : children}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}
export function Button({ label, onPress, variant = 'primary', disabled = false, busy = false, hint }: {
  label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger'; disabled?: boolean; busy?: boolean; hint?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
    accessibilityState={{ disabled: disabled || busy, busy }} disabled={disabled || busy} onPress={onPress}
    style={({ pressed }) => [styles.button, variant === 'secondary' && styles.secondary, variant === 'danger' && styles.danger, (disabled || busy) && styles.disabled, pressed && styles.pressed]}>
    {busy && <ActivityIndicator color={variant === 'primary' ? c.background : c.text} />}
    <Text style={[styles.buttonText, variant !== 'primary' && styles.lightText]}>{label}</Text>
  </Pressable>;
}
export function Badge({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'success' | 'danger' | 'warning' }) {
  const color = { muted: c.muted, success: c.primary, danger: c.danger, warning: c.warning }[tone];
  return <View style={styles.badge}><View style={[styles.dot, { backgroundColor: color }]} /><Text style={[styles.badgeText, { color }]}>{label}</Text></View>;
}
export function Heading({ eyebrow, title, description }: { eyebrow?: string; title: string; description?: string }) {
  return <View style={styles.heading}>{eyebrow && <Text style={styles.eyebrow}>{eyebrow}</Text>}<Text accessibilityRole="header" style={styles.title}>{title}</Text>{description && <Text style={styles.body}>{description}</Text>}</View>;
}
export function Notice({ text, error = false }: { text: string; error?: boolean }) {
  return <View style={[styles.notice, error && styles.errorNotice]}><Text accessibilityRole={error ? 'alert' : undefined} accessibilityLiveRegion="polite" style={[styles.body, error && { color: c.danger }]}>{text}</Text></View>;
}
export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.background },
  content: { width: '100%', maxWidth: theme.layout.maxWidth, alignSelf: 'center', padding: 20, paddingBottom: 32, gap: 24 },
  card: { backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: theme.radius.card, padding: 20, gap: 16 },
  heading: { gap: 8 }, eyebrow: { color: c.primary, fontSize: 11, letterSpacing: 2, fontWeight: '700' },
  title: { color: c.text, fontSize: theme.type.title, fontWeight: '700', letterSpacing: -0.8 },
  sectionTitle: { color: c.text, fontSize: theme.type.heading, fontWeight: '600', flexShrink: 1 },
  body: { color: c.muted, fontSize: theme.type.body, lineHeight: 23 }, label: { color: c.text, fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  button: { minHeight: theme.layout.minTouch + 6, borderRadius: theme.radius.control, backgroundColor: c.primary, paddingHorizontal: 20, paddingVertical: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10 },
  secondary: { backgroundColor: c.elevated, borderWidth: 1, borderColor: c.border }, danger: { backgroundColor: '#40252F', borderWidth: 1, borderColor: c.danger },
  buttonText: { color: c.background, fontSize: theme.type.label, fontWeight: '700', textAlign: 'center', flexShrink: 1 }, lightText: { color: c.text },
  disabled: { opacity: 0.45 }, pressed: { opacity: 0.75, transform: [{ scale: 0.99 }] },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: c.background, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 20, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 }, badgeText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  notice: { backgroundColor: c.elevated, padding: 16, borderRadius: 16, borderLeftWidth: 3, borderLeftColor: c.primary }, errorNotice: { borderLeftColor: c.danger },
  input: { backgroundColor: c.background, borderWidth: 1, borderColor: c.border, borderRadius: 16, padding: 16, color: c.text, minHeight: 56, fontSize: 16 },
});
