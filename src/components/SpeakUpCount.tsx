import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../state/AuthContext';
import { canKeepAccounts } from '../../functions/src/shared/permissions';
import { loadSpeakCount } from '../lib/speakUp';
import '../pages/speak/speak.css';

/** 8A: on Today, Andy and Doreen see how many anonymous reports are new or urgent. Nothing shows when all is read. */
function SpeakUpCount() {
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

/**
 * Speak up on every first page (Andy, 2026-12-16, 1A 3A): a slim card near the top that opens the anonymous report
 * page for this place. Andy and Doreen also see the new and urgent count above it.
 */
export function SpeakUpCard({ orgId }: { orgId?: string | null }) {
  return (
    <>
      <SpeakUpCount />
      {orgId && (
        <Link to={`/speak/${orgId}`} className="speak-card">
          <span aria-hidden="true" className="speak-card-icon">🛡</span>
          <span><strong>Speak up:</strong> report misconduct, an incident or an idea, without your name</span>
          <span aria-hidden="true" className="speak-card-go">›</span>
        </Link>
      )}
    </>
  );
}
