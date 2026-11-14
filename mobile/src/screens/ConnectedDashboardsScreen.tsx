import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { Button, Heading, Notice, Screen } from '../components/ui';
import LinkedDashboards from '../components/LinkedDashboards';
import copy from '../constants/copy';
import SessionControl from '../components/SessionControl';

export default function ConnectedDashboardsScreen() {
  const { assistant: a, preferences: p } = useWalklin();
  const t = copy[p.language];
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  return <Screen><Heading eyebrow={t.privacy} title={t.connectedDashboards} description={t.devicesIntro} />
    <SessionControl />
    {a.pairedDevice ? <LinkedDashboards key={a.pairedDevice.access_token} token={a.pairedDevice.access_token} french={p.language === 'French'} onAuthLost={a.invalidateAuthentication} active={focused} />
      : <><Notice text={t.pairingNeeded} /><Button label={t.pairPhone} onPress={() => a.setPairingModalVisible(true)} /></>}
  </Screen>;
}
