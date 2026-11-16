import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { AssistantProvider } from '../state/AssistantProvider';
import AppNavigator from '../navigation/AppNavigator';
import PairingSheet from '../components/PairingSheet';

export default function RootLayout() {
  return <SafeAreaProvider><AssistantProvider>
    <StatusBar style="light" />
    <AppNavigator />
    <PairingSheet />
  </AssistantProvider></SafeAreaProvider>;
}
