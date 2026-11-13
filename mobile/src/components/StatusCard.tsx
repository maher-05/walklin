
import { StyleSheet, Text, View } from 'react-native';

import colors from '../constants/colors';

// Props received from DashboardScreen
type StatusCardProps = {
  title: string;
  isOn: boolean;
  onLabel: string;
  offLabel: string;
  connectedLabel: string;
  notConnectedLabel: string;
};

// Displays the status of a device
export default function StatusCard({
  title,
  isOn,
  onLabel,
  offLabel,
  connectedLabel,
  notConnectedLabel,
}: StatusCardProps) {
  return (
    <View style={styles.statusCard}>
      <Text style={styles.cardTitle}>{title}</Text>

      {/* Device status indicator */}
      <View style={styles.statusRow}>
        <View
          style={[
            styles.smallDot,
            { backgroundColor: isOn ? colors.primary : colors.dim },
          ]}
        />

        <Text style={styles.cardStatus}>
          {isOn ? onLabel : offLabel}
        </Text>
      </View>

      {/* Additional connection information */}
      <Text style={styles.cardDescription}>
        {isOn ? connectedLabel : notConnectedLabel}
      </Text>
    </View>
  );
}

// Component styles
const styles = StyleSheet.create({
  statusCard: {
    flex: 1,
    minWidth: 130,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 20,
    padding: 16,
  },
  cardTitle: {
    color: colors.muted,
    fontSize: 14,
    marginBottom: 14,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 6,
  },
  smallDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  cardStatus: {
    color: colors.text,
    fontSize: 17,
    fontWeight: 'bold',
  },
  cardDescription: {
    color: colors.muted,
    fontSize: 12,
  },
});
