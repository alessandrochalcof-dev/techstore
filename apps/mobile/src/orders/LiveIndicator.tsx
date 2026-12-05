import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../ui/theme';
import { useStreamState } from './useOrderStream';

const label = {
  live: 'En vivo',
  connecting: 'Conectando…',
  offline: 'Sin conexión en vivo',
} as const;
const dot = { live: '#22c55e', connecting: '#f59e0b', offline: '#94a3b8' } as const;

/** Estado del stream SSE de pedidos. */
export function LiveIndicator() {
  const state = useStreamState((s) => s.state);
  return (
    <View style={styles.row} accessibilityLabel={`Actualizaciones: ${label[state]}`}>
      <View style={[styles.dot, { backgroundColor: dot[state] }]} />
      <Text style={styles.text}>{label[state]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { fontSize: 12, color: colors.muted },
});
