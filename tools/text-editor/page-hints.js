const pages = {
  HomePage: '/', MatchList: '/matchlist', PlayersList: '/players',
  HeroesList: '/heroes', HeroDetail: '/hero/1', ItemsList: '/items',
  Stats: '/stats', TeamsList: '/teams', WeekPage: '/week',
  Community: '/community', Help: '/help', Search: '/search',
  Updates: '/updates', Privacy: '/privacy', NotFound: '/not-found',
};

export function suggestedPage(item) {
  if (!item || item.type !== 'catalog') return null;
  if (item.key.startsWith('navigation.')) return '/';
  const file = item.origin?.file;
  if (!file) return null;
  const page = file.match(/^frontend\/src\/pages\/([^/]+)\.jsx$/);
  if (page) return pages[page[1]] || null;
  if (/^frontend\/src\/components\/heroes\//.test(file)) return '/hero/1';
  if (/^frontend\/src\/components\/stats\//.test(file)) return '/stats';
  if (/^frontend\/src\/components\/week\//.test(file)) return '/week';
  if (/^frontend\/src\/components\/home\//.test(file)) return '/';
  if (file === 'templates/base.html' || file === 'frontend/src/App.jsx' ||
      file === 'frontend/src/components/DLNS_Header.jsx') return '/';
  const template = file.match(/^templates\/(community|help|search|updates)\.html$/);
  return template ? `/${template[1]}` : null;
}
