import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../services/api';
import { poll } from '../services/polling';
import { getThumbnailUrl, getTimeline, type TimelineFrame } from '../services/timeline';

type Props = { token: string; sessionId: string; language: 'en' | 'fr' };

/** Mount with key={sessionId} so a new session starts from a clean state. */
/** Timeline of frames the backend kept (sharp, new) with their OCR text and objects. */
export default function FrameTimeline({ token, sessionId, language }: Props) {
  const french = language === 'fr';
  const [frames, setFrames] = useState<TimelineFrame[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    return poll(async signal => {
      const found = await getTimeline(token, sessionId, signal);
      if (signal.aborted) return false;
      setFrames(found); setState('ready');
      for (const frame of found.slice(0, 12)) {
        if (thumbsRef.current[frame.frame_id]) continue;
        try {
          const url = await getThumbnailUrl(token, sessionId, frame.frame_id, signal);
          thumbsRef.current = { ...thumbsRef.current, [frame.frame_id]: url };
          setThumbs(thumbsRef.current);
        } catch { /* a thumbnail is optional; the row still shows its evidence */ }
      }
    }, error => {
      setState(error instanceof ApiError && error.status === 503 ? 'unavailable' : 'error');
      return error instanceof ApiError && [401, 403, 404].includes(error.status) ? false : 10000;
    }, 8000);
  }, [token, sessionId]);

  useEffect(() => () => { Object.values(thumbsRef.current).forEach(url => URL.revokeObjectURL(url)); thumbsRef.current = {}; }, [sessionId]);

  return <section className="content-card timeline-card" aria-labelledby="timeline-title">
    <div className="live-heading"><div><h3 id="timeline-title">{french ? 'Images mémorisées' : 'Stored frames'}</h3>
      <p className="muted-note">{french ? 'Images nettes et nouvelles gardées par Walklin, avec le texte lu et les objets détectés. Visages floutés.' : 'Sharp, new frames Walklin kept, with the text it read and the objects it detected. Faces are blurred.'}</p></div></div>
    {state === 'loading' && <p className="muted-note">{french ? 'Chargement…' : 'Loading…'}</p>}
    {state === 'unavailable' && <p className="muted-note">{french ? 'La mémoire multimédia est désactivée sur le serveur.' : 'Multimedia storage is turned off on the backend.'}</p>}
    {state === 'error' && <p role="alert" className="error-text">{french ? 'Chronologie indisponible.' : 'Timeline unavailable.'}</p>}
    {state === 'ready' && frames.length === 0 && <p className="muted-note">{french ? 'Aucune image gardée pour le moment.' : 'No frames kept yet.'}</p>}
    {frames.length > 0 && <ol className="frame-timeline">
      {frames.map(frame => <li key={frame.frame_id} className="frame-item">
        {thumbs[frame.frame_id]
          ? <img src={thumbs[frame.frame_id]} alt={french ? 'Image mémorisée' : 'Stored frame'} width={160} height={120} />
          : <div className="frame-placeholder" aria-hidden="true" />}
        <div className="frame-meta">
          <time dateTime={frame.captured_at}>{new Date(frame.captured_at).toLocaleTimeString(language)}</time>
          {frame.ocr_texts.length > 0 && <p><b>{french ? 'Texte' : 'Text'}:</b> {frame.ocr_texts.join(' · ')}</p>}
          {frame.object_labels.length > 0 && <p><b>{french ? 'Objets' : 'Objects'}:</b> {frame.object_labels.join(', ')}</p>}
          {!frame.ocr_texts.length && !frame.object_labels.length && <p className="muted-note">{french ? 'Pas encore analysée' : 'Not analysed yet'}</p>}
        </div>
      </li>)}
    </ol>}
  </section>;
}
