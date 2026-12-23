import fs from 'node:fs';
import path from 'node:path';

const pages = {
  HomePage: '/', MatchList: '/matchlist', MatchDetail: '/match/{match}',
  PlayersList: '/players', PlayerDetail: '/player/{player}', PlayerHeroDetail: '/player/{player}/hero/{hero}',
  HeroesList: '/heroes', HeroDetail: '/hero/{hero}', ItemsList: '/items', ItemDetail: '/item/{item}',
  Stats: '/stats', TeamsList: '/teams', TeamDetail: '/team/{team}', WeekPage: '/week/{week}',
  Community: '/community', Help: '/help', Search: '/search', Updates: '/updates',
  Privacy: '/privacy', NotFound: '/not-found', interviews: '/interviews',
  interviews_admin: '/interviews/upload', ReactAdmin: '/react-admin',
  SiteBannerAdmin: '/react-admin/help-config', BracketAdmin: '/admin/brackets/',
  BracketView: '/admin/brackets/view', MatchAdmin: '/admin/matches',
  AnalyticsAdmin: '/admin/analytics', SystemAdmin: '/admin/system',
};

const components = {
  heroes: '/hero/{hero}', stats: '/stats', week: '/week/{week}', home: '/',
  items: '/item/{item}', player: '/player/{player}', team: '/team/{team}',
  laning: '/match/{match}?tab=laning', nav: '/',
};

const special = {
  'frontend/src/components/MatchHeader.jsx': '/match/{match}',
  'frontend/src/components/MatchMap.jsx': '/match/{match}',
  'frontend/src/components/MatchReplay.jsx': '/match/{match}',
  'frontend/src/components/ReplayButton.jsx': '/match/{match}',
  'frontend/src/components/TimelineHeader.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/TimelineMapPanel.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/TimelineFeed.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/TimelineLanes.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/TimelineRoster.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/TimelineTransport.jsx': '/match/{match}?tab=timeline',
  'frontend/src/components/SettingsMenu.jsx': '/',
  'frontend/src/components/DLNS_Header.jsx': '/',
  'frontend/src/components/StreamStatusStrip.jsx': '/',
  'frontend/src/components/ErrorBoundary.jsx': '/',
  'frontend/src/components/items/ItemsTable.jsx': '/items',
  'frontend/src/components/items/ItemsGrid.jsx': '/items',
  'frontend/src/components/items/ItemControls.jsx': '/items',
  'frontend/src/components/player/HeroStatTiles.jsx': '/player/{player}/hero/{hero}',
  'frontend/src/components/player/HeroItemBuildBody.jsx': '/player/{player}/hero/{hero}',
  'frontend/src/components/player/AbilityBuildBody.jsx': '/player/{player}/hero/{hero}',
  'frontend/src/components/player/LaneCardBody.jsx': '/player/{player}/hero/{hero}',
  'frontend/src/components/player/HeroRankBadges.jsx': '/player/{player}/hero/{hero}',
  'frontend/src/spoilers/Spoiler.jsx': '/match/{match}',
  'frontend/src/App.jsx': '/',
  'templates/base.html': '/',
  'templates/match.html': '/__text-editor/template/match/{match}',
  'templates/user.html': '/player/{player}',
  'templates/profile.html': '/player/{player}',
  'templates/statistics.html': '/stats',
  'templates/api_docs.html': '/api/docs',
  'templates/home.html': '/',
  'templates/help.html': '/help',
  'templates/community.html': '/community',
  'templates/search.html': '/search',
  'templates/updates.html': '/updates',
  'templates/dlns_exporter/index.html': '/dlns/',
  'templates/dlns_exporter/results.html': '/dlns/results',
  'templates/admin/panel.html': '/admin/',
  'templates/admin/cdn.html': '/admin/cdn',
};

export function resolvePage(route, examples = {}) {
  if (typeof route !== 'string') return null;
  if (route === '/player/{player}/hero/{hero}') {
    return examples.playerHero ? `/player/${examples.playerHero.player}/hero/${examples.playerHero.hero}` : null;
  }
  if (/\{(match|player|hero|item|team|week)\}/.test(route) &&
      [...route.matchAll(/\{(match|player|hero|item|team|week)\}/g)].some((match) => !examples[match[1]])) return null;
  return route.replace(/\{(match|player|hero|item|team|week)\}/g, (_, key) =>
    key === 'team' ? encodeURIComponent(examples[key]) : examples[key]);
}

function directPage(file) {
  if (special[file]) return special[file];
  const page = file?.match(/^frontend\/src\/pages\/([^/]+)\.jsx$/);
  if (page) return pages[page[1]] || null;
  const component = file?.match(/^frontend\/src\/components\/([^/]+)\//);
  return component ? components[component[1]] || null : null;
}

export function suggestedPage(item, examples = {}) {
  if (item?.key === 'frontend_components.MatchHeader_Bans') return examples.matchBans ? `/match/${examples.matchBans}` : null;
  if (item?.key?.startsWith('frontend_components.MatchHeader_Watch')) return examples.matchVod ? `/match/${examples.matchVod}` : null;
  return resolvePage(item?.type === 'catalog' ? (item.key.startsWith('navigation.') ? '/' : directPage(item.origin?.file)) : null, examples);
}

export function buildPageIndex(root, examples = {}) {
  const base = path.join(root, 'frontend', 'src');
  const imports = new Map();
  const origins = new Map();
  const read = (file) => fs.readFileSync(path.join(root, ...file.split('/')), 'utf8');
  const walk = (directory) => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(filename);
      else if (entry.isFile() && /\.(jsx|js)$/.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name)) {
        const relative = path.relative(root, filename).split(path.sep).join('/');
        const source = read(relative);
        const targets = [];
        for (const match of source.matchAll(/(?:from\s*|import\s*\()\s*["']([^"']+)["']/g)) {
          if (!match[1].startsWith('.')) continue;
          const target = path.posix.normalize(path.posix.join(path.posix.dirname(relative), match[1]));
          for (const name of [target, `${target}.jsx`, `${target}.js`, `${target}/index.jsx`, `${target}/index.js`]) {
            if (fs.existsSync(path.join(root, ...name.split('/')))) { targets.push(name); break; }
          }
        }
        imports.set(relative, targets);
        for (const match of source.matchAll(/__dlnsSiteText\(\s*["']([A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*)["']/g)) {
          if (!origins.has(match[1])) origins.set(match[1], []);
          origins.get(match[1]).push(relative);
        }
      }
    }
  };
  walk(base);
  const routes = new Map();
  for (const [name, route] of Object.entries(pages)) {
    const page = `frontend/src/pages/${name}.jsx`;
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      if (!routes.has(file)) routes.set(file, []);
      if (!routes.get(file).includes(route)) routes.get(file).push(route);
      for (const target of imports.get(file) || []) visit(target);
    };
    visit(page);
  }
  return (item) => {
    if (item.type !== 'catalog') return item;
    const sources = [...new Set([item.origin?.file, ...(origins.get(item.key) || [])].filter(Boolean))];
    let preferred = item.key.startsWith('navigation.') ? '/' : directPage(sources[0]);
    if (sources[0] === 'templates/match.html' && /(?:Match_Not_Found|Match_Not_Available|requested_match)/i.test(item.key)) {
      preferred = '/__text-editor/template/match/0';
    }
    if (item.key === 'frontend_components.MatchHeader_Bans' && examples.matchBans) {
      preferred = `/match/${examples.matchBans}`;
    }
    if (item.key.startsWith('frontend_components.MatchHeader_Watch') && examples.matchVod) {
      preferred = `/match/${examples.matchVod}`;
    }
    if (preferred === '/player/{player}/hero/{hero}' && examples.playerHero) {
      preferred = `/player/${examples.playerHero.player}/hero/${examples.playerHero.hero}`;
    }
    let candidates = [preferred, ...sources.flatMap((source) => routes.get(source) || [])];
    if (item.key === 'frontend_components.MatchHeader_Bans') {
      candidates = (examples.matchBansPages || (examples.matchBans ? [examples.matchBans] : [])).map((id) => `/match/${id}`);
    }
    if (item.key.startsWith('frontend_components.MatchHeader_Watch')) {
      candidates = (examples.matchVodPages || (examples.matchVod ? [examples.matchVod] : [])).map((id) => `/match/${id}`);
    }
    const resolved = [...new Set(candidates.map((route) => resolvePage(route, examples)).filter(Boolean))];
    return { ...item, page: resolved[0] || null, pages: resolved,
      protected: resolved[0]?.startsWith('/admin') || false,
      origin: item.origin || (sources[0] ? { file: sources[0], line: null } : null) };
  };
}
