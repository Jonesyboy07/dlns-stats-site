import { siteText as __dlnsSiteText } from "./utils/siteText.js";
import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Link,
  Navigate,
  useLocation,
  useParams,
} from "react-router-dom";
import MatchList from "./pages/MatchList";
import HomePage from "./pages/HomePage";
import DLNS_Header from "./components/DLNS_Header";
import { cdnImage } from "./utils/cdn";
import ScrollToTop from "./components/ScrollToTop";
import { applyPageMeta, routeMetaFor } from "./utils/seo";
import "./App.css";

const MatchDetail = lazy(() => import("./pages/MatchDetail"));
const PlayersList = lazy(() => import("./pages/PlayersList"));
const PlayerDetail = lazy(() => import("./pages/PlayerDetail"));
const HeroesList = lazy(() => import("./pages/HeroesList"));
const HeroDetail = lazy(() => import("./pages/HeroDetail"));
const ItemsList = lazy(() => import("./pages/ItemsList"));
const ItemDetail = lazy(() => import("./pages/ItemDetail"));
const PlayerHeroDetail = lazy(() => import("./pages/PlayerHeroDetail"));
const Stats = lazy(() => import("./pages/Stats"));
const TeamsList = lazy(() => import("./pages/TeamsList"));
const TeamDetail = lazy(() => import("./pages/TeamDetail"));
const WeekPage = lazy(() => import("./pages/WeekPage"));
const ReactAdmin = lazy(() => import("./pages/ReactAdmin"));
const SiteBannerAdmin = lazy(() => import("./pages/SiteBannerAdmin"));
const SystemAdmin = lazy(() => import("./pages/SystemAdmin"));
const Community = lazy(() => import("./pages/Community"));
const Help = lazy(() => import("./pages/Help"));
const Search = lazy(() => import("./pages/Search"));
const Updates = lazy(() => import("./pages/Updates"));
const Privacy = lazy(() => import("./pages/Privacy"));
const AnalyticsAdmin = lazy(() => import("./pages/AnalyticsAdmin"));
const NotFound = lazy(() => import("./pages/NotFound"));
const OverlayStudio = lazy(() => import("./pages/OverlayStudio"));

/** The series page was retired; send old `/series/:id` links to the match. */
function SeriesRedirect() {
  const { matchId } = useParams();
  return <Navigate to={`/matches/${matchId}`} replace />;
}

function Navigation() {
  const location = useLocation();

  const navItems = [
    { path: "/", label: __dlnsSiteText("frontend_other.App_Matches_2") },
    { path: "/players", label: __dlnsSiteText("frontend_other.App_Players_2") },
    { path: "/teams", label: __dlnsSiteText("frontend_other.App_Teams") },
    { path: "/heroes", label: __dlnsSiteText("frontend_other.App_Heroes_2") },
    { path: "/items", label: __dlnsSiteText("frontend_other.App_Items") },
    { path: "/stats", label: __dlnsSiteText("frontend_other.App_Stats_2") },
    { path: "/weeks", label: __dlnsSiteText("frontend_other.App_Night_Shift") },
  ];

  return (
    <nav className="bg-white border-b border-gray-200">
      <div className="container mx-auto px-4">
        <div className="flex items-center space-x-8 h-14">
          {navItems.map((item) => (
            <Link
              key={item.path}
              to={item.path}
              className={`text-sm font-medium transition-colors hover:text-purple-600 ${
                location.pathname === item.path
                  ? "text-purple-600 border-b-2 border-purple-600"
                  : "text-gray-600"
              }`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>
    </nav>
  );
}

/**
 * Applies route-level metadata on every navigation. Page components overwrite it
 * with richer titles once their data loads, so this only needs to be a sensible
 * immediate fallback (and the final state for pages that never fetch data).
 */
function RouteSeo() {
  const location = useLocation();
  const firstRender = useRef(true);
  useEffect(() => {
    // On a full page load the server already rendered richer metadata (and
    // JSON-LD), so only in-app navigations need the client-side fallback.
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    applyPageMeta(routeMetaFor(location.pathname));
  }, [location.pathname]);
  return null;
}

function App() {
  // The gothic backdrop is ~3.6 MB of decoration. Loading it after the first
  // paint keeps it from competing with the LCP text/fonts on every route.
  const [showBackground, setShowBackground] = useState(false);
  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(() => setShowBackground(true), { timeout: 2500 });
      return () => window.cancelIdleCallback?.(id);
    }
    const id = setTimeout(() => setShowBackground(true), 1200);
    return () => clearTimeout(id);
  }, []);

  return (
    <BrowserRouter>
      <RouteSeo />
      <ScrollToTop />
      <div className="relative min-h-screen flex flex-col bg-base">
        {/* Background image, black & white, fades to bg colour toward bottom */}
        {showBackground && (
          <div
            aria-hidden="true"
            className="absolute top-0 left-0 right-0 h-[620px] bg-cover bg-top bg-no-repeat grayscale opacity-[0.16] pointer-events-none z-0 [mask-image:linear-gradient(to_bottom,black_0%,black_25%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_25%,transparent_100%)]"
            style={{ backgroundImage: `url("${cdnImage("background/background_gothic_jpg.jpeg")}")` }}
          />
        )}

        {/* The site's only gradient: a soft violet glow under the nav, layered over
            the grayscale image (so it is deliberately NOT part of the grayscale
            filter above). */}
        <div
          aria-hidden="true"
          className="absolute top-0 left-0 right-0 h-[620px] pointer-events-none z-0"
          style={{ background: "var(--color-accent-glow)" }}
        />

        <div className="relative z-10 flex flex-col flex-1">
          <DLNS_Header />

          <main className="w-full max-w-7xl mx-auto flex-1 py-8">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/home" element={<HomePage />} />
              <Route path="/matchlist" element={<MatchList />} />
              <Route path="/match/:matchId" element={<MatchDetail />} />
              <Route path="/matches/:matchId" element={<MatchDetail />} />
              {/* Retired series page: old links land on the match. */}
              <Route path="/series/:matchId" element={<SeriesRedirect />} />
              <Route path="/players" element={<PlayersList />} />
              <Route path="/player/:accountId" element={<PlayerDetail />} />
              <Route path="/users/:accountId" element={<PlayerDetail />} />
              <Route path="/heroes" element={<HeroesList />} />
              <Route path="/hero/:heroId" element={<HeroDetail />} />
              <Route path="/items" element={<ItemsList />} />
              <Route path="/item/:itemId" element={<ItemDetail />} />
              <Route
                path="/player/:accountId/hero/:heroId"
                element={<PlayerHeroDetail />}
              />
              <Route path="/stats" element={<Stats />} />
              <Route path="/stats/" element={<Stats />} />
              <Route path="/overlays" element={<OverlayStudio />} />
              <Route path="/teams" element={<TeamsList />} />
              <Route path="/team/:teamName" element={<TeamDetail />} />
              <Route path="/week" element={<WeekPage />} />
              <Route path="/week/:week" element={<WeekPage />} />
              <Route path="/react-admin" element={<ReactAdmin />} />
              <Route path="/react-admin/help-config" element={<SiteBannerAdmin />} />
              <Route path="/react-admin/site-banner" element={<SiteBannerAdmin />} />
              <Route path="/admin/system" element={<SystemAdmin />} />
              <Route path="/community" element={<Community />} />
              <Route path="/help" element={<Help />} />
              <Route path="/search" element={<Search />} />
              <Route path="/updates" element={<Updates />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/admin/analytics" element={<AnalyticsAdmin />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </main>

          <footer className="border-t border-gray-700/50 text-gray-400 mt-16">
            <div className="max-w-7xl mx-auto px-4 py-8 flex flex-col sm:flex-row justify-between gap-6">
              <div>
                <p className="text-gray-200 font-semibold text-sm mb-1">{__dlnsSiteText("frontend_other.App_DLNS_Stats")}</p>
                <p className="text-xs">{__dlnsSiteText("frontend_other.App_Deadlock_Night_Shift_match_statistics")}</p>
              </div>
              <div className="flex gap-8 text-sm">
                <div className="flex flex-col gap-2">
                  <span className="text-gray-200 font-semibold text-xs uppercase tracking-wider mb-1">{__dlnsSiteText("frontend_other.App_Browse")}</span>
                  <Link to="/" className="hover:text-white transition-colors">{__dlnsSiteText("frontend_other.App_Matches")}</Link>
                  <Link
                    to="/players"
                    className="hover:text-white transition-colors"
                  >{__dlnsSiteText("frontend_other.App_Players")}</Link>
                  <Link
                    to="/heroes"
                    className="hover:text-white transition-colors"
                  >{__dlnsSiteText("frontend_other.App_Heroes")}</Link>
                  <Link
                    to="/stats"
                    className="hover:text-white transition-colors"
                  >{__dlnsSiteText("frontend_other.App_Stats")}</Link>
                  <Link to="/overlays" className="hover:text-white transition-colors">OBS overlays</Link>
                  <Link
                    to="/community"
                    className="hover:text-white transition-colors"
                  >{__dlnsSiteText("frontend_other.App_Community")}</Link>
                  <Link
                    to="/privacy"
                    className="hover:text-white transition-colors"
                  >{__dlnsSiteText("frontend_other.App_Privacy_analytics_opt_out")}</Link>
                </div>
              </div>
            </div>
            <div className="border-t border-gray-700/50 text-center text-xs py-4 text-gray-600">{__dlnsSiteText("frontend_other.App_Built_with_React_Flask_Tailwind_CSS")}<p>{__dlnsSiteText("frontend_other.App_v0_0_1")}</p>
            </div>
          </footer>
        </div>
      </div>
    </BrowserRouter>
  );
}

export default App;
