import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';

export default function AssistantOrb({ active, speaking, error }: { active: boolean; speaking: boolean; error: boolean }) {
  const [scale] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive) setReduceMotion(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { alive = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (reduceMotion || (!active && !speaking)) { scale.setValue(1); return; }
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(scale, { toValue: speaking ? 1.07 : 1.035, duration: speaking ? 650 : 1600, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: speaking ? 650 : 1600, useNativeDriver: true }),
    ]));
    animation.start(); return () => animation.stop();
  }, [active, speaking, reduceMotion, scale]);
  const tint = error ? colors.danger : speaking ? colors.secondary : colors.primary;
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.stage}>
    <View style={[s.outer, { borderColor: `${tint}35` }]} />
    <View style={[s.orbit, { borderColor: `${tint}55` }]} />
    <Animated.View style={[s.orb, { borderColor: tint, backgroundColor: error ? '#3E2532' : colors.primarySoft, transform: [{ scale }] }]}>
      <View style={[s.core, { backgroundColor: tint }]}><View style={s.pupil} /></View>
      <View style={[s.glint, { backgroundColor: tint }]} />
    </Animated.View>
    <View style={[s.satellite, { backgroundColor: tint }]} />
  </View>;
}
const s = StyleSheet.create({
  stage: { height: 218, width: 218, alignSelf: 'center', justifyContent: 'center', alignItems: 'center' },
  outer: { position: 'absolute', width: 212, height: 212, borderRadius: 106, borderWidth: 1 },
  orbit: { position: 'absolute', width: 180, height: 180, borderRadius: 90, borderWidth: 1, transform: [{ rotate: '25deg' }, { scaleX: 1.12 }] },
  orb: { height: 146, width: 146, borderRadius: 73, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  core: { width: 70, height: 70, borderRadius: 35, justifyContent: 'center', alignItems: 'center' },
  pupil: { width: 23, height: 23, borderRadius: 12, backgroundColor: colors.background },
  glint: { position: 'absolute', top: 29, right: 30, width: 8, height: 8, borderRadius: 4, opacity: 0.6 },
  satellite: { position: 'absolute', right: 19, top: 41, width: 8, height: 8, borderRadius: 4 },
});
