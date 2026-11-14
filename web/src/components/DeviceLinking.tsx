import { useEffect, useRef, useState } from 'react';
import { ApiError, errorFeedback } from '../services/api';
import { generateApproval, approvalStatus } from '../services/dashboardLinks';
import { remainingSeconds, type LinkRequest } from '../services/linkContract';
import { poll } from '../services/polling';

type Props = { token: string; french: boolean; onAuthLost: () => void };
export default function DeviceLinking({ token, french, onAuthLost }: Props) {
  const [approval, setApproval] = useState<LinkRequest | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [reconciliation, setReconciliation] = useState<{ requestId: string; outcome: 'checked' | 'unconfirmed' } | null>(null);
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current?.abort(); }; }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = approval ? remainingSeconds(approval.expires_at, now) : 0;
  const requestId = approval?.request_id;
  const requestStatus = approval?.status;
  const expired = seconds === 0;
  useEffect(() => {
    if (!requestId || requestStatus !== 'pending' || expired) return;
    const attempt = generation.current;
    return poll(async signal => {
      const result = await approvalStatus(token, requestId, signal);
      if (signal.aborted || generation.current !== attempt) return false;
      if (result.request_id !== requestId) throw new Error('Invalid request response.');
      setApproval(current => current?.request_id === requestId ? { ...current, ...result } : current);
      setError(null);
      return result.status === 'pending';
    }, error => {
      setError(error);
      if (error instanceof ApiError && error.status === 401) { onAuthLost(); return false; }
      return error instanceof ApiError && error.status === 429 ? 15000 : 6000;
    });
  // Only the expiry boundary changes the polling lifetime.
  }, [requestId, requestStatus, expired, token, onAuthLost]);
  useEffect(() => {
    if (!requestId || requestStatus !== 'pending' || !expired) return;
    const attempt = generation.current;
    const controller = new AbortController();
    let disposed = false;
    // One final request per expiry transition; no polling/retry after this bound.
    const timeout = setTimeout(() => {
      if (!disposed && generation.current === attempt) {
        setReconciliation({ requestId, outcome: 'unconfirmed' });
        controller.abort();
      }
    }, 5000);
    void approvalStatus(token, requestId, controller.signal).then(result => {
      if (disposed || controller.signal.aborted || generation.current !== attempt) return;
      if (result.request_id !== requestId) throw new Error('Invalid request response.');
      // A still-pending final response must not revive an expired code or polling.
      if (result.status !== 'pending') setApproval(current => current?.request_id === requestId ? { ...current, ...result } : current);
      setReconciliation({ requestId, outcome: 'checked' });
      setError(null);
    }).catch(error => {
      if (disposed || controller.signal.aborted || generation.current !== attempt) return;
      setError(error);
      setReconciliation({ requestId, outcome: 'unconfirmed' });
      if (error instanceof ApiError && error.status === 401) onAuthLost();
    }).finally(() => clearTimeout(timeout));
    return () => { disposed = true; clearTimeout(timeout); controller.abort(); };
  }, [requestId, requestStatus, expired, token, onAuthLost]);
  async function generate() {
    if (pending.current) return;
    generation.current += 1;
    const controller = new AbortController(); pending.current = controller;
    setCopied(false); setCopyFailed(false);
    setBusy(true); setError(null); setApproval(null); setReconciliation(null);
    try {
      const result = await generateApproval(token, controller.signal);
      if (!controller.signal.aborted) { setApproval(result); setNow(Date.now()); }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error);
        if (error instanceof ApiError && error.status === 401) onAuthLost();
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const checkingFinalStatus = requestStatus === 'pending' && expired && reconciliation?.requestId !== requestId;
  const status = approval?.status === 'pending' && seconds === 0 ? 'expired' : approval?.status;
  const labels = french ? { pending: 'En attente', approved: 'Autorisé', expired: 'Code expiré', cancelled: 'Annulé' } : { pending: 'Awaiting approval', approved: 'Authorized', expired: 'Code expired', cancelled: 'Cancelled' };
  return <section className="content-card link-card">
    <p className="eyebrow">{french ? 'AUTORISATION DU TÉLÉPHONE' : 'PHONE AUTHORIZATION'}</p>
    <h3>{french ? 'Associer un téléphone' : 'Link your phone'}</h3>
    <p>{french ? 'Sur le téléphone appairé, ouvrez Tableaux de bord associés, saisissez ce code puis confirmez.' : 'On your paired phone, open Linked Dashboards, enter this code, review the request and approve.'}</p>
    {approval && <div role="status" aria-live="polite">
      {status === 'pending' && <><div className="approval-code" aria-label={french ? 'Code à huit chiffres' : 'Eight-digit approval code'}>{approval.approval_code.slice(0, 4)} {approval.approval_code.slice(4)}</div>
      <p>{french ? 'Expire dans' : 'Expires in'} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p></>}
      <p className="link-status">{status && labels[status]}</p>
      {checkingFinalStatus && <p>{french ? 'Vérification finale de l’autorisation…' : 'Checking final approval status…'}</p>}
      {status === 'expired' && reconciliation?.requestId === requestId && reconciliation?.outcome === 'unconfirmed' && <p>{french ? 'Le statut final n’a pas pu être confirmé. Vérifiez les téléphones associés.' : 'Final approval could not be confirmed. Check the connected phones.'}</p>}
    </div>}
    <button className="primary-button" disabled={busy || status === 'pending'} onClick={() => { void generate(); }}>{busy ? (french ? 'Création…' : 'Generating…') : (french ? 'Générer un nouveau code' : 'Generate approval code')}</button>
{status === 'pending' && <button className="secondary-button" onClick={() => { void navigator.clipboard?.writeText(approval!.approval_code).then(() => { if (mounted.current) { setCopied(true); setCopyFailed(false); } }).catch(() => { if (mounted.current) setCopyFailed(true); }); if (!navigator.clipboard) setCopyFailed(true); }}>{french ? 'Copier le code' : 'Copy code'}</button>}
    <p role="status">{copyFailed ? (french ? 'Copie impossible. S?lectionnez le code.' : 'Copy unavailable. Select the code manually.') : copied ? (french ? 'Code copi?' : 'Code copied') : ''}</p>
    {error !== null && <p role="alert" className="error-text">{errorFeedback(error, french)}</p>}
    <p className="muted-note">{french ? 'Le redémarrage du serveur ou le rechargement du navigateur nécessite un nouvel appairage.' : 'Server restart or browser refresh requires pairing and linking again.'}</p>
  </section>;
}
