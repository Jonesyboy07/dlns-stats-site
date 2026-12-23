const navigation = {
  thisWeek: 'nightShift', matches: 'nightShift',
  players: 'teams', teams: 'teams',
  heroes: 'stats', items: 'stats', allStats: 'stats', allStatsAndLeaderboards: 'stats',
  browse: 'stats', leaderboards: 'stats',
};

const playerTabs = {
  DamageProfile: 'Profile', DeathProfile: 'Profile', SoulsProfile: 'Profile',
  HeroWeekMatrix: 'Heroes', HeroPool: 'Heroes', PlayerMatchTable: 'Matches',
  TeammatesPanel: 'Teams', OpponentsPanel: 'Teams', TenureTimeline: 'Teams',
};

export function disclosureHints(item) {
  if (item?.type !== 'catalog') return [];
  if (item.key.startsWith('navigation.')) {
    const group = navigation[item.key.split('.')[1]];
    return group ? [{ selectors: [`button[aria-controls="nav-desktop-${group}"]`, `button[aria-controls="nav-mobile-${group}"]`] }] : [];
  }
  const file = item.origin?.file || '';
  const name = file.split('/').pop()?.replace(/\.[^.]+$/, '');
  if (item.key === 'frontend_components.MatchHeader_Bans') return [];
  if (file === 'frontend/src/components/SettingsMenu.jsx' && !item.key.endsWith('.SettingsMenu_Settings')) {
    return [{ selectors: ['button[aria-controls="settings-desktop"]', 'button[aria-controls="settings-mobile"]'] }];
  }
  if (file === 'frontend/src/components/TimelineMapPanel.jsx' &&
      /(?:Heat|Range|Kill_lines|Options)/i.test(item.key)) {
    return [{ selector: 'button[aria-expanded="false"]', scope: 'Map' }];
  }
  if (file === 'frontend/src/components/stats/PeriodPicker.jsx') {
    return [{ selector: 'button[aria-expanded="false"][aria-haspopup="dialog"]' }];
  }
  if (file === 'frontend/src/components/stats/MobileFilterSheet.jsx') {
    return [{ selector: 'button[aria-haspopup="dialog"]', label: 'Filters' }];
  }
  if (file === 'frontend/src/components/player/HeroPool.jsx' &&
      /(?:No_result|Win|Loss|Unknown_opponent|Recent|Last|Matchup)/i.test(item.key)) {
    return [{ selector: '[role="button"][aria-expanded="false"]', scope: 'Hero pool' }];
  }
  if (file === 'frontend/src/components/team/RosterAccordion.jsx') {
    return [{ selector: 'button[aria-expanded="false"]', scope: 'Roster' }];
  }
  if (file === 'frontend/src/components/stats/RecordsTab.jsx' &&
      /(?:View_match|Top)/i.test(item.key)) {
    return [{ selector: 'button[aria-expanded="false"]' }];
  }
  if (file === 'templates/match.html' &&
      /(?:Filter|Team|Amber_Team|Sapphire_Team|Cancel|Apply_Filter|Close)/i.test(item.key)) {
    return [{ selector: '[data-open-modal="#matchFilters"]' }];
  }
  if (file === 'templates/home.html' && /(?:Filter|Apply|Cancel)/i.test(item.key)) {
    return [{ selector: '[data-open-modal="#homeFilters"]' }];
  }
  if (file === 'templates/user.html' && /(?:Filter|Apply|Cancel)/i.test(item.key)) {
    return [{ selector: '[data-open-modal="#userFilters"]' }];
  }
  if (file === 'frontend/src/pages/PlayerDetail.jsx' && /(?:All_matches)/i.test(item.key)) {
    return [{ tab: 'Matches' }];
  }
  if (file.startsWith('frontend/src/components/player/') && playerTabs[name]) {
    return [{ tab: playerTabs[name] }];
  }
  if (file === 'frontend/src/components/team/TeamPlayersTab.jsx') return [{ tab: 'Players' }];
  if (file === 'frontend/src/components/team/TeamSeriesTab.jsx') return [{ tab: 'Series' }];
  if (file === 'frontend/src/components/stats/HeroesTab.jsx') return [{ tab: 'Heroes' }];
  if (file === 'frontend/src/components/stats/LeaderboardsTab.jsx') return [{ tab: 'Leaderboards' }];
  if (file === 'frontend/src/components/stats/RecordsTab.jsx') return [{ tab: 'Records' }];
  if (file === 'frontend/src/components/stats/OverviewTab.jsx') return [{ tab: 'Overview' }];
  return [];
}
