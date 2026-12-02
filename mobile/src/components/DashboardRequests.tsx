import { useCallback, useLayoutEffect, useRef } from 'react';
import { Text } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useWalklin } from '../state/AssistantProvider';
import { Button, Card, Notice, styles } from './ui';

export default function DashboardRequests() {
  const { dashboardRequests, dashboardVoice, preferences } = useWalklin();
  const cancelVoice = useRef(dashboardVoice.cancel);
  useLayoutEffect(() => { cancelVoice.current = dashboardVoice.cancel; }, [dashboardVoice.cancel]);
  useFocusEffect(useCallback(() => () => cancelVoice.current(), []));
  const french = preferences.language === 'French';
  return <>
    {dashboardRequests.error && <Notice error text={french ? 'Demandes de connexion indisponibles.' : 'Connection requests are temporarily unavailable.'} />}
    {dashboardVoice.feedback && (!dashboardVoice.feedbackRequestId || dashboardRequests.requests.some(request => request.request_id === dashboardVoice.feedbackRequestId)) && <Notice text={dashboardVoice.feedback} />}
    {dashboardRequests.requests.map(request => <Card key={request.request_id}>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.sectionTitle}>{request.dashboard_name}</Text>
      <Text style={styles.body}>{french
        ? 'Ce tableau de bord demande à voir votre caméra pendant les sessions en direct. Le nom est fourni par le navigateur.'
        : 'This dashboard wants to view your camera during live sessions. The browser provides its display name.'}</Text>
      <Button label={french ? 'Accepter' : 'Accept'} hint={request.dashboard_name} busy={dashboardRequests.busy === request.request_id}
        disabled={dashboardRequests.busy !== null}
        onPress={() => { dashboardVoice.cancel(request.request_id); void dashboardRequests.decide(request.request_id, 'approve'); }} />
      <Button label={french ? 'Refuser' : 'Reject'} hint={request.dashboard_name} variant="secondary" disabled={dashboardRequests.busy !== null}
        onPress={() => { dashboardVoice.cancel(request.request_id); void dashboardRequests.decide(request.request_id, 'reject'); }} />
      {!dashboardVoice.view && <Button label={french ? 'Répondre par la voix' : 'Respond by voice'} variant="secondary"
        hint={request.dashboard_name} disabled={dashboardRequests.busy !== null} onPress={() => dashboardVoice.begin(request)} />}
      {dashboardVoice.view?.id === request.request_id && dashboardVoice.view.phase !== 'complete' && <>
        {dashboardVoice.view.prompt && <Notice text={dashboardVoice.view.prompt} />}
        {dashboardVoice.view.automatic && dashboardVoice.view.phase === 'recording' && <Notice text={french ? 'Écoute automatique…' : 'Listening automatically…'} />}
        {!dashboardVoice.view.automatic && dashboardVoice.view.phase === 'ready' && <Button label={french ? 'Enregistrer la commande' : 'Record command'}
          onPress={() => { void dashboardVoice.record(request.request_id); }} />}
        {!dashboardVoice.view.automatic && dashboardVoice.view.phase === 'recording' && <Button label={french ? 'Terminer l’enregistrement' : 'Finish recording'}
          onPress={() => { void dashboardVoice.submit(request.request_id); }} />}
        {dashboardVoice.view.phase === 'processing' && <Notice text={french ? 'Vérification de la commande…' : 'Checking the command…'} />}
        <Button label={french ? 'Annuler la réponse vocale' : 'Cancel voice response'} variant="secondary"
          onPress={() => dashboardVoice.cancel(request.request_id)} />
      </>}
    </Card>)}
  </>;
}
