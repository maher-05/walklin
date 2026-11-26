import DashboardScreen from '../screens/DashboardScreen';
import { useWalklin } from '../state/AssistantProvider';

export default function AssistantRoute() {
  const { connection } = useWalklin();
  return <DashboardScreen key={connection.url} />;
}
