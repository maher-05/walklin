import ConnectedDashboardsScreen from '../screens/ConnectedDashboardsScreen';
import { useWalklin } from '../state/AssistantProvider';

export default function DashboardsRoute() {
  const { connection } = useWalklin();
  return <ConnectedDashboardsScreen key={connection.url} />;
}
