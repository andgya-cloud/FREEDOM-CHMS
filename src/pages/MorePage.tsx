import { Link } from 'react-router-dom';
import { useAuth } from '../state/AuthContext';
import { useOrg } from '../state/OrgContext';
import { USHER_ROLE_ID, isPrayerManager } from '../../functions/src/shared/permissions';

/**
 * Freedom Church's "More" (Andy, 2026-11-01, 1A): the places used now and then, so the menu keeps five buttons.
 */
export function MorePage() {
  const { can, profile } = useAuth();
  const { current } = useOrg();
  const items = [
    { show: can('people.read') && profile?.roleId !== USHER_ROLE_ID, to: '/reports', label: 'Reports', detail: 'The scorecard, weekly, monthly and giving reports' },
    { show: true, to: '/calendar', label: '📅 Calendar', detail: 'Upcoming events, with reminders on your phone and by email' },
    { show: current?.type === 'church_campus' && (can('users.manage') || /^dorothymoha(r)?t$/.test((profile?.displayName ?? '').toLowerCase().replace(/[^a-z]/g, ''))), to: '/sunday-school', label: '🧒 Sunday school', detail: 'The classes, each class count and the Sunday school room' },
    { show: current?.type === 'church_campus' && (can('users.manage') || profile?.roleId === 'youth' || /^doreen(mayaka|guya)$/.test((profile?.displayName ?? '').toLowerCase().replace(/[^a-z]/g, ''))), to: '/youth', label: '🔥 Youth', detail: 'The youth count, the youth timetable and the Youth room' },
    { show: current?.type === 'church_campus' && (can('rota.manage') || can('users.manage')), to: '/service-hosts', label: '🎤 Service Hosts', detail: 'Who hosts each service, the hosts list and the requirements document' },
    { show: current?.type === 'church_campus' && isPrayerManager(profile, current.id), to: '/prayer-schedule', label: '🙏 Sunday Prayer', detail: 'Who leads prayer each Sunday, the prayer leaders and their requirements' },
    { show: current?.type === 'church_campus', to: '/updates', label: 'Photos and wins', detail: 'Testimonies, events, pastoral care and incidents, as conversations' },
    { show: current?.type === 'church_campus', to: '/conversations', label: 'Private conversations', detail: 'Worries about a member, read only by Andy, Doreen and the leaders' },
    { show: can('pastoral.read') || can('followups.manage') || can('settings.manage'), to: '/notice', label: '✦ Write a notice', detail: 'Type a few lines; the helper writes the WhatsApp group message' },
    { show: !!current, to: `/speak/${current?.id ?? ''}`, label: '🛡 Speak up (anonymous)', detail: 'Report misconduct, an incident, a worry or an idea, without your name' },
    { show: true, to: '/manual', label: 'User manual', detail: 'How to do each job, step by step, with pictures' },
    { show: true, to: '/settings', label: 'Settings', detail: 'Staff accounts, messages, this device and sign out' },
  ];
  return (
    <div className="page narrow">
      <h1>More</h1>
      <ul className="link-list">
        {items.filter((i) => i.show).map((i) => (
          <li key={i.to}>
            <Link to={i.to}>
              <span className="link-title">{i.label}</span>
              <span className="link-detail">{i.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
