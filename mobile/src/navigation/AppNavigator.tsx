import { Tabs } from 'expo-router';
import { ActivityIndicator, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useWalklin } from '../state/AssistantProvider';
import copy from '../constants/copy';
import { theme } from '../constants/theme';
import NavigationIcon from '../components/NavigationIcon';

export default function AppNavigator() {
  const { preferences } = useWalklin();
  const t = copy[preferences.language];
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const c = theme.colors;
  if (!preferences.loaded) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.background, gap: 16 }}><ActivityIndicator color={c.primary} accessibilityLabel={t.loading} /><Text style={{ color: c.muted }}>{t.loading}</Text></View>;
  return <Tabs screenOptions={{
    headerShown: false,
    sceneStyle: { backgroundColor: c.background },
    tabBarActiveTintColor: c.primary, tabBarInactiveTintColor: c.muted,
    tabBarLabelPosition: 'below-icon', tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
    tabBarLabel: ({ color, children }) => <Text style={{ color, fontSize: 11, fontWeight: '600', textAlign: 'center', flexShrink: 1 }}>{children}</Text>,
    tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border, paddingTop: 9,
      paddingBottom: Math.max(insets.bottom, 10), height: 62 + Math.max(insets.bottom, 10) + Math.max(0, fontScale - 1) * 40 },
  }}>
    <Tabs.Screen name="index" options={{ title: t.assistant, tabBarIcon: ({ color }) => <NavigationIcon kind="assistant" color={color} /> }} />
    <Tabs.Screen name="dashboards" options={{ title: t.dashboards, tabBarIcon: ({ color }) => <NavigationIcon kind="devices" color={color} /> }} />
    <Tabs.Screen name="settings" options={{ title: t.settings, tabBarIcon: ({ color }) => <NavigationIcon kind="settings" color={color} /> }} />
  </Tabs>;
}
