import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../services/api';
import { availablePhones, cancelConnection, claimConnection, createConnection, type AvailablePhone, type ClaimStatus, type ConnectionRequest } from '../services/dashboardConnection';
import { poll } from '../services/polling';

type Props = { french: boolean; onAuthorized: (token: string) => void };
type Attempt = { connection?: ConnectionRequest; stop?: () => void };

export default function DeviceLinking({ french, onAuthorized }: Props) {
  const [phones, setPhones] = useState<AvailablePhone[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('Walklin Web Dashboard');
  const [status, setStatus] = useState<ClaimStatus | 'sending' | 'dismissed' | null>(null);
  const [discoveryError, setDiscoveryError] = useState(false);
  const [requestError, setRequestError] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const selected = phones.some(phone => phone.device_id === selection) ? selection : '';

  useEffect(() => poll(async signal => {
    const found = await availablePhones(signal);
    if (signal.aborted) return false;
    setPhones(found);
    setLoaded(true);
    setDiscoveryError(false);
  }, () => {
    setDiscoveryError(true);
    return 6000;
  }, 3000), []);

  function abandon() {
    const current = attempt.current;
    attempt.current = null;
    current?.stop?.();
    if (current?.connection) void cancelConnection(current.connection).catch(() => {});
  }
  useEffect(() => abandon, []);

  async function send() {
    if (!selected || attempt.current || !name.trim() || discoveryError) return;
    const current: Attempt = {};
    attempt.current = current;
    setStatus('sending');
    setRequestError(false);
    try {
      const connection = await createConnection(selected, name.trim());
      if (attempt.current !== current) {
        void cancelConnection(connection).catch(() => {});
        return;
      }
      current.connection = connection;
      setStatus('pending');
      // The server can extend an approved request by two minutes from approval.
      const deadline = performance.now() + 245000;
      function finish(next: ClaimStatus | null): false {
        current.stop?.();
        attempt.current = null;
        setStatus(next);
        return false;
      }
      current.stop = poll(async signal => {
        if (performance.now() > deadline) { abandon(); return finish('expired'); }
        const result = await claimConnection(connection, signal);
        if (signal.aborted || attempt.current !== current) return false;
        setRequestError(false);
        if (result.status === 'pending') return true;
        if (result.status === 'approved' && result.token) onAuthorized(result.token);
        return finish(result.status);
      }, error => {
        setRequestError(true);
        if (performance.now() > deadline) { abandon(); return finish('expired'); }
        if (error instanceof ApiError && error.status === 404) return finish('expired');
        if (error instanceof ApiError && [400, 401, 403, 409, 422].includes(error.status)) return finish(null);
        return 5000;
      }, 2000);
    } catch {
      if (attempt.current !== current) return;
      attempt.current = null;
      setStatus(null);
      setRequestError(true);
    }
  }

  const waiting = status === 'sending' || status === 'pending';
  const labels = french
    ? { sending: 'Envoi de la demande', pending: 'En attente de l\u2019accord du t\u00e9l\u00e9phone', approved: 'Acc\u00e8s autoris\u00e9', rejected: 'Demande refus\u00e9e', expired: 'Demande expir\u00e9e', cancelled: 'Demande annul\u00e9e', dismissed: 'Demande ferm\u00e9e dans ce navigateur' }
    : { sending: 'Sending request', pending: 'Waiting for phone approval', approved: 'Access authorized', rejected: 'Request rejected', expired: 'Request expired', cancelled: 'Request cancelled', dismissed: 'Request closed in this browser' };
  return <section className="content-card link-card">
    <h3>{french ? 'Connecter un t\u00e9l\u00e9phone' : 'Connect a phone'}</h3>
    <p>{french ? 'Choisissez un t\u00e9l\u00e9phone. Son utilisateur doit approuver la demande.' : 'Choose a phone. Its user must approve the request.'}</p>
    <label className="session-select">{french ? 'Nom du tableau de bord' : 'Dashboard name'}
      <input value={name} maxLength={80} disabled={waiting} onChange={event => setName(event.target.value)} />
    </label>
    <label className="session-select">{french ? 'T\u00e9l\u00e9phones disponibles' : 'Available phones'}
      <select value={selected} onChange={event => {
        if (waiting) { abandon(); setStatus('dismissed'); }
        setRequestError(false);
        setSelection(event.target.value);
      }}>
        <option value="">{french ? 'Choisir un t\u00e9l\u00e9phone' : 'Choose a phone'}</option>
        {phones.map(phone => <option key={phone.device_id} value={phone.device_id}>{phone.device_name}{phone.session_active ? (french ? ' / Session active' : ' / Active session') : ''}</option>)}
      </select>
    </label>
    {loaded && !phones.length && !discoveryError && <p role="status">{french ? 'Aucun t\u00e9l\u00e9phone disponible.' : 'No phones available.'}</p>}
    <button type="button" className="primary-button" disabled={!selected || !name.trim() || waiting || discoveryError} onClick={() => { void send(); }}>
      {french ? 'Demander l\u2019acc\u00e8s' : 'Request access'}
    </button>
    {waiting && <button type="button" className="secondary-button" onClick={() => { abandon(); setStatus('dismissed'); setRequestError(false); }}>
      {french ? 'Annuler la demande' : 'Cancel request'}
    </button>}
    {status && <p role="status">{labels[status]}</p>}
    {discoveryError && <p role="alert">{french ? 'Liste des t\u00e9l\u00e9phones indisponible.' : 'Phone discovery is unavailable.'}</p>}
    {requestError && <p role="alert">{french ? 'Impossible de confirmer la demande.' : 'The connection request could not be confirmed.'}</p>}
  </section>;
}
