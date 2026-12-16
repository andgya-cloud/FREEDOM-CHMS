import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../state/AuthContext';
import { canKeepAccounts } from '../../functions/src/shared/permissions';
import { loadSpeakCount } from '../lib/speakUp';
import '../pages/speak/speak.css';

/** 8A: on Today, Andy and Doreen see how many anonymous reports are new or urgent. Nothing shows when all is read. */
export function SpeakUpCount() {
  const { profile } = useAuth();
  const keeper = canKeepAccounts(profile);
  const [n, setN] = useState<{ unread: number; urgent: number; open: number } | null>(null);
  useEffect(() => {
    if (!keeper) return;
    let live = true;
    loadSpeakCount().then((c) => { if (live) setN(c); }, () => undefined);
    return () => { live = false; };
  }, [keeper]);
  if (!keeper || !n || (!n.unread && !n.urgent)) return null;
  const parts = [n.unread ? `${n.unread} new` : '', n.urgent ? `${n.urgent} urgent` : ''].filter(Boolean).join(', ');
  return (
    <Link to="/speak-up" className={`speak-count ${n.urgent ? 'urgent' : ''}`}>
      <span aria-hidden="true">🛡</span>
      <span><strong>Speak up:</strong> {parts} anonymous {n.unread + n.urgent === 1 ? 'report' : 'reports'}</span>
    </Link>
  );
}
