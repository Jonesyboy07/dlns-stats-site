/**
 * Single source for the header nav. Desktop dropdowns and mobile panels both
 * map over this, so the two layouts can't drift apart.
 *
 * `match` lists the path prefixes that make a section "active" (a deep link
 * like /player/123 lights up Teams). A menu row is "current" when the path
 * equals its `to`. A column can have a visible `label` heading, or an
 * `srLabel` that names its list for screen readers only; with neither, the
 * list is named after the menu. An item may carry an optional `sub` line.
 */
import text from '../../../../localisation/en/navigation.json';

export const NAV = [
  {
    id: 'nightShift',
    label: text.nightShift,
    match: ['/week', '/matchlist', '/match', '/matches', '/series'],
    columns: [
      {
        items: [
          { label: text.thisWeek, to: '/week' },
          { label: text.matches, to: '/matchlist' },
        ],
      },
    ],
  },
  {
    id: 'teams',
    label: text.teams,
    match: ['/teams', '/team', '/players', '/player', '/users'],
    columns: [
      {
        items: [
          { label: text.players, to: '/players' },
          { label: text.teams, to: '/teams' },
        ],
      },
    ],
  },
  {
    id: 'stats',
    label: text.stats,
    match: ['/stats', '/heroes', '/hero', '/items', '/item'],
    columns: [
      {
        srLabel: text.browse,
        items: [
          { label: text.heroes, to: '/heroes' },
          { label: text.items, to: '/items' },
        ],
      },
      {
        srLabel: text.leaderboards,
        items: [{ label: text.allStats, to: '/stats' }, { label: text.overlays, to: '/overlays' }],
      },
    ],
    /* Mobile panel footer link. */
    footer: { label: text.allStatsAndLeaderboards, to: '/stats' },
  },
  { id: 'community', label: text.community, to: '/community', match: ['/community'] },
];

/** True when `pathname` is `prefix` itself or sits under it. */
export function pathMatches(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isSectionActive(group, pathname) {
  return (group.match || []).some((prefix) => pathMatches(pathname, prefix));
}

export function isCurrentPage(item, pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return path === item.to;
}
