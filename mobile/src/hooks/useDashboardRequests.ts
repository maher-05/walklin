import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError } from '../services/walklinApi';
import { decideDashboardRequest, getDashboardRequests, isPendingRequest, type DashboardRequest } from '../services/dashboardLinks';
import { isSpeechActive, speak } from '../services/speechService';
import type { Language } from '../types/assistant';

type RequestOwner = {
  token: string;
  signal: AbortSignal;
  requests: DashboardRequest[];
  handled: Set<string>;
  deciding: string | null;
  announcement?: { requestId: string; controller: AbortController };
};

function cancelAnnouncement(owner: RequestOwner) {
  const announcement = owner.announcement;
  owner.announcement = undefined;
  announcement?.controller.abort();
}

export function useDashboardRequests(token: string | undefined, language: Language, voiceEnabled: boolean,
  handsFreeOrAudioBusy: boolean | (() => boolean), audioBusyOrAuthLost: (() => boolean) | (() => void),
  maybeAuthLost?: () => void) {
  // Keep the pre-hands-free hook signature working for existing screens and
  // test harnesses: (token, language, voiceEnabled, audioBusy, onAuthLost).
  const handsFreeEnabled = typeof handsFreeOrAudioBusy === 'boolean' ? handsFreeOrAudioBusy : false;
  const audioBusy = (typeof handsFreeOrAudioBusy === 'function' ? handsFreeOrAudioBusy : audioBusyOrAuthLost) as () => boolean;
  const onAuthLost = (typeof handsFreeOrAudioBusy === 'function' ? audioBusyOrAuthLost : maybeAuthLost) as () => void;
  const [requests, setRequests] = useState<DashboardRequest[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [approvedCount, setApprovedCount] = useState(0);
  const [visibleToken, setVisibleToken] = useState<string>();
  const live = useRef<RequestOwner | null>(null);
  const announcements = useRef({ language, voiceEnabled, handsFreeEnabled, audioBusy });
  useEffect(() => { announcements.current = { language, voiceEnabled, handsFreeEnabled, audioBusy }; }, [language, voiceEnabled, handsFreeEnabled, audioBusy]);

  useEffect(() => {
    let disposed = false;
    void Promise.resolve().then(() => {
      if (disposed) return;
      setVisibleToken(token); setRequests([]); setBusy(null); setError(false);
      if (AppState.currentState === 'active') start();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const announced = new Set<string>();
    const handled = new Set<string>();
    let controller: AbortController | undefined;
    async function poll(owner: RequestOwner) {
      let interval = 2000;
      try {
        const found = await getDashboardRequests(owner.token, owner.signal);
        if (owner.signal.aborted) return;
        owner.requests = found.filter(item => !handled.has(item.request_id) && isPendingRequest(item));
        if (owner.announcement && !owner.requests.some(item => item.request_id === owner.announcement?.requestId)) {
          cancelAnnouncement(owner);
        }
        setRequests(owner.requests);
        setError(false);
        const speech = announcements.current;
        const next = owner.requests.find(item => !announced.has(item.request_id) && owner.deciding !== item.request_id);
        // The automatic dashboard voice flow owns its announcement when
        // Hands-Free Mode is enabled. This avoids two prompts for one request.
        if (next && speech.voiceEnabled && !speech.handsFreeEnabled && !speech.audioBusy() && !isSpeechActive()) {
          announced.add(next.request_id);
          const announcement = { requestId: next.request_id, controller: new AbortController() };
          owner.announcement = announcement;
          const french = speech.language === 'French';
          const name = next.dashboard_name;
          void speak(french ? `${name} souhaite acc\u00e9der \u00e0 votre cam\u00e9ra. Acceptez-vous ?`
            : `${name} wants to view your camera. Do you approve?`, french ? 'french' : 'english',
          { remember: false, signal: announcement.controller.signal, onComplete: () => {
            if (owner.announcement === announcement) owner.announcement = undefined;
          } });
        }
      } catch (cause) {
        if (owner.signal.aborted) return;
        cancelAnnouncement(owner);
        owner.requests = [];
        setRequests([]);
        if (cause instanceof ApiError && cause.status === 401) { onAuthLost(); return; }
        setError(true);
        interval = 8000;
      }
      if (!owner.signal.aborted) timer = setTimeout(() => { void poll(owner); }, interval);
    }
    function stop() {
      clearTimeout(timer);
      if (live.current) cancelAnnouncement(live.current);
      controller?.abort();
      controller = undefined;
      live.current = null;
    }
    function start() {
      if (controller || !token) return;
      controller = new AbortController();
      const owner: RequestOwner = { token, signal: controller.signal, requests: [], handled, deciding: null };
      live.current = owner;
      void poll(owner);
    }
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') start();
      else { stop(); setRequests([]); setBusy(null); }
    });
    return () => { disposed = true; stop(); subscription.remove(); };
  }, [token, onAuthLost]);

  async function decide(requestId: string, decision: 'approve' | 'reject') {
    const owner = live.current;
    const request = owner?.requests.find(item => item.request_id === requestId);
    if (!owner || owner.token !== token || owner.signal.aborted || AppState.currentState !== 'active' ||
        owner.deciding || !request || !isPendingRequest(request)) return;
    owner.deciding = requestId;
    if (owner.announcement?.requestId === requestId) cancelAnnouncement(owner);
    setBusy(requestId);
    try {
      await decideDashboardRequest(owner.token, requestId, decision, owner.signal);
      owner.handled.add(requestId);
      if (!owner.signal.aborted && decision === 'approve') setApprovedCount(count => count + 1);
    } catch (cause) {
      if (owner.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) onAuthLost();
      else if (cause instanceof ApiError && [404, 409, 410].includes(cause.status)) owner.handled.add(requestId);
      else setError(true);
    } finally {
      if (live.current === owner) {
        owner.requests = owner.requests.filter(item => !owner.handled.has(item.request_id));
        setRequests(owner.requests);
        owner.deciding = null;
        setBusy(null);
      }
    }
  }
  const visible = !!token && visibleToken === token;
  function finishVoiceDecision(id: string, action: 'approve' | 'reject') {
    const owner = live.current;
    if (!owner || owner.token !== token || owner.signal.aborted || owner.handled.has(id)) return;
    owner.handled.add(id);
    owner.requests = owner.requests.filter(item => item.request_id !== id);
    setRequests(owner.requests);
    if (action === 'approve') setApprovedCount(count => count + 1);
  }
  return { requests: visible ? requests : [], busy: visible ? busy : null, error: visible && error, approvedCount, decide, finishVoiceDecision };
}
