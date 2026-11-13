
import { Pressable, StyleSheet, Text } from 'react-native';

import colors from '../constants/colors';

// Props received from DashboardScreen
type ActionCardProps = {
  title: string;
  subtitle: string;
  onPress: () => void;
};

// Reusable clickable card
export default function ActionCard({
  title,
  subtitle,
  onPress,
}: ActionCardProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.actionCard,
        pressed && styles.pressed,
      ]}
      onPress={onPress}
      accessibilityRole="button"
    >
      <Text style={styles.actionTitle}>{title}</Text>
      <Text style={styles.actionSubtitle}>{subtitle}</Text>
    </Pressable>
  );
}

// Component styles
const styles = StyleSheet.create({
  actionCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    padding: 22,
    minHeight: 90,
  },
  actionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 6,
  },
  actionSubtitle: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 20,
  },
  pressed: {
    opacity: 0.75,
  },
});
