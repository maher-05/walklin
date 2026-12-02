import DashboardRequests from '../components/DashboardRequests';
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { Button, Heading, Notice, Screen } from '../components/ui';
import LinkedDashboards from '../components/LinkedDashboards';
import copy from '../constants/copy';
import SessionControl from '../components/SessionControl';

export default function ConnectedDashboardsScreen() {
  const { assistant: a, preferences: p, dashboardRequests } = useWalklin();
  const t = copy[p.language];
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  const french = p.language === 'French';
  return <Screen><Heading eyebrow={t.privacy} title={t.connectedDashboards} description={french ? 'G\u00e9rez les demandes et les acc\u00e8s \u00e0 votre cam\u00e9ra.' : 'Manage requests and access to your camera.'} />
    <SessionControl />
    <DashboardRequests />
    {a.pairedDevice ? <LinkedDashboards key={a.pairedDevice.access_token} token={a.pairedDevice.access_token} french={p.language === 'French'} onAuthLost={a.invalidateAuthentication} active={focused} activeSessionId={a.activeSession?.session_id} approvedCount={dashboardRequests.approvedCount} />
      : <><Notice text={french ? 'T?l?phone d\u00e9connect\u00e9.' : 'Phone disconnected.'} /><Button label={french ? 'Connecter le t\u00e9l\u00e9phone' : 'Connect phone'} busy={a.enrollmentBusy} onPress={() => { a.setSignedOut(false); void a.enroll(); }} /></>}
  </Screen>;
}
