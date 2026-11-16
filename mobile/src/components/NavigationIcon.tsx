import { StyleSheet, View, type ColorValue } from 'react-native';

/** Small native shapes keep navigation crisp without an icon/font dependency. */
export default function NavigationIcon({ kind, color: suppliedColor }: { kind: 'assistant' | 'devices' | 'settings'; color?: ColorValue | null }) {
  const color = suppliedColor ?? '#9FB0C8';
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.box}>
    {kind === 'assistant' ? <View style={[s.lens, { borderColor: color }]}><View style={[s.dot, { backgroundColor: color }]} /></View>
      : kind === 'devices' ? <><View style={[s.monitor, { borderColor: color }]} /><View style={[s.foot, { backgroundColor: color }]} /></>
        : <>{[4, 11, 18].map((top, index) => <View key={top} style={[s.line, { top, backgroundColor: color }]}><View style={[s.knob, { left: index === 1 ? 12 : 4, borderColor: color }]} /></View>)}</>}
  </View>;
}
const s = StyleSheet.create({
  box: { width: 24, height: 24, justifyContent: 'center', alignItems: 'center' },
  lens: { width: 21, height: 21, borderRadius: 11, borderWidth: 1.8, alignItems: 'center', justifyContent: 'center' }, dot: { height: 7, width: 7, borderRadius: 4 },
  monitor: { width: 22, height: 16, borderRadius: 4, borderWidth: 1.8, marginTop: -3 }, foot: { height: 2, width: 10, marginTop: 3, borderRadius: 1 },
  line: { position: 'absolute', width: 22, height: 1.5, borderRadius: 1 }, knob: { position: 'absolute', top: -2.5, width: 5, height: 6, borderWidth: 1.5, backgroundColor: '#141F31', borderRadius: 2 },
});
