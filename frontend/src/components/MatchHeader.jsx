import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import { Link } from "react-router-dom";
import ReplayButton from "./ReplayButton";
import TeamLogo from "./TeamLogo";
import HeroIcon from "./HeroIcon";
import Spoiler from "../spoilers/Spoiler";

/** A team's hero bans: small greyed portraits with the ban number, in ban order. */
function BanStrip({ bans, align = "left" }) {
  if (!bans?.length) return null;
  const label = <span className="text-[10px] font-heading font-semibold uppercase tracking-wider text-gray-500">{__dlnsSiteText("frontend_components.MatchHeader_Bans")}</span>;
  // Bans read in ban order on both sides; the label sits on the outer edge.
  return (
    <div className="flex items-center gap-1.5">
      {align === "left" && label}
      {bans.map((b) => (
        <span key={b.order} className="relative" title={`Ban ${b.order}: ${b.name}`}>
          <HeroIcon name={b.name} size="h-7 w-7" className="grayscale opacity-70 ring-1 ring-red-500/60" />
          <span className="absolute -bottom-1 -right-1 text-[9px] leading-none font-bold bg-gray-900 text-red-300 rounded px-0.5">
            {b.order}
          </span>
        </span>
      ))}
      {align === "right" && label}
    </div>
  );
}

export default function MatchHeader({
  matchId = "93812686",
  weekLabel = "Night Shift #47",
  date = "Jul 14, 2026 · 17:12",
  winner = null, // "amber" | "sapphire" | null
  games = [1, 2, 3],
  activeGame = 2,
  seriesUrl,
  weekUrl,
  setTitle,
  vodUrl = "",
  amberTeamName = "Amber",
  sapphireTeamName = "Sapphire",
  amberSouls = 0,
  sapphireSouls = 0,
  amberKda = { k: 0, d: 0, a: 0 },
  sapphireKda = { k: 0, d: 0, a: 0 },
  amberBans = [],
  sapphireBans = [],
}) {
  return (
    <div className="w-full bg-panel border border-border rounded-t-xl shadow-lg overflow-hidden">
      {/* ===== Desktop header ===== */}
      <div className="hidden lg:block">
      {/* Top meta row */}
      <div className="flex flex-wrap justify-between items-center gap-x-3.5 gap-y-1 px-5 pt-4 pb-3 border-b border-border-dashed">
        <div className="flex items-center gap-2.5 text-[13px] font-heading font-medium text-muted tracking-[.04em] uppercase">
          <span className="text-dim">{__dlnsSiteText("frontend_components.MatchHeader_Match")}{" "}
            <span className="text-secondary tracking-normal">
              {matchId}
            </span>
          </span>
                    {setTitle && (
            <>
              <span className="w-[3px] h-[3px] rounded-full bg-dim" />
              <span className="text-dim">{setTitle}</span>
            </>
          )}
          <span className="w-[3px] h-[3px] rounded-full bg-dim" />
          {weekUrl ? (
            <a
              href={weekUrl}
              className="text-accent-light hover:text-accent-light/80 transition-colors"
            >
              {weekLabel}
            </a>
          ) : (
            <span className="text-accent-light">{weekLabel}</span>
          )}

        </div>

        <div className="flex flex-wrap items-center justify-end gap-x-3.5 gap-y-1">
          <span className="text-[13px] font-body font-normal text-dim">
            {date}
          </span>

          {vodUrl ? (
            <a
              href={vodUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={__dlnsSiteText("frontend_components.MatchHeader_Watch_the_match_VOD")}
              className="text-[13px] font-heading font-semibold tracking-[.02em] flex items-center gap-1.5 text-red-400/90 hover:text-accent transition-colors"
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M8 5v14l11-7z" />
              </svg>{__dlnsSiteText("frontend_components.MatchHeader_Watch_VOD")}</a>
          ) : null}
          <ReplayButton matchId={matchId} />
          {/* Opens the series on its week page; hidden when the match has no week. */}
          {seriesUrl && (
            <Link
              to={seriesUrl}
              className="text-[13px] font-heading font-semibold tracking-[.02em] flex items-center gap-1 text-accent-light hover:text-accent transition-colors"
            >{__dlnsSiteText("frontend_components.MatchHeader_View_Full_Series")}</Link>
          )}
        </div>
      </div>

      {/* Team row: amber | series games | sapphire */}
      <Spoiler id={`match:${matchId}`} inline={false} replace="Match results hidden — click to reveal">
      <div className="flex items-stretch justify-between gap-4 px-5 py-4 bg-gradient-to-r from-amber-950/40 via-gray-900/60 to-blue-950/40">
        {/* Team A (amber / left) */}
        <div className="flex-1 flex items-center gap-4 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {amberTeamName ? (
                <TeamLogo name={amberTeamName} size="h-9 w-9" rounded="rounded-md" priority />
              ) : null}
              {amberTeamName ? (
                <Link
                  to={`/team/${encodeURIComponent(amberTeamName)}`}
                  className="block text-amber-50 text-2xl font-bold uppercase hover:underline truncate"
                >
                  <Spoiler id={`match:${matchId}`} replace="Team ?">{amberTeamName}</Spoiler>
                </Link>
              ) : (
                <span className="block text-amber-300 text-2xl font-bold uppercase">{__dlnsSiteText("frontend_components.MatchHeader_Amber_2")}</span>
              )}
              {winner === "amber" && <Spoiler id={`match:${matchId}`} replace="" reveal={false}><WinBadge /></Spoiler>}
            </div>
            <div className="text-sm text-amber-100/80 mt-0.5 whitespace-nowrap">
              <span className="text-amber-300 font-semibold">
                <Spoiler id={`match:${matchId}`} replace="? souls">{amberSouls.toLocaleString()}{__dlnsSiteText("frontend_components.MatchHeader_souls")}</Spoiler>
              </span>
              <span className="text-gray-500 mx-2">·</span>
              <span className="text-green-400 font-semibold">{amberKda.k}</span>
              <span className="text-gray-500"> / </span>
              <span className="text-red-400">{amberKda.d}</span>
              <span className="text-gray-500"> / </span>
              <span className="text-orange-400">{amberKda.a}</span>
            </div>
          </div>
          <div className="ml-auto pr-2">
            <BanStrip bans={amberBans} align="left" />
          </div>
        </div>

        {/* Center: series games */}
        <div className="flex flex-col items-center justify-center px-6 border-x border-gray-700 shrink-0">
          <div className="text-[11px] font-heading font-semibold uppercase tracking-wider text-gray-400 mb-2">{__dlnsSiteText("frontend_components.MatchHeader_Series_Games")}</div>
          <div className="flex items-center gap-2">
            {games.map((g) => {
              const gameNum = typeof g === "object" ? g.game : g;
              const gameMatchId = typeof g === "object" ? g.matchId : null;
              const active = gameNum === activeGame;
              return (
                <a
                  key={gameNum}
                  href={gameMatchId ? `/match/${gameMatchId}` : "#"}
                  className={`px-3 py-1 text-xs font-heading font-semibold tracking-[.03em] rounded-full transition-colors ${
                    active
                      ? "bg-accent-bg-strong border border-accent-border text-accent-light"
                      : "bg-transparent border border-border text-dim hover:bg-white/5"
                  }`}
                >
                  {String(gameNum).replace(/^Game\s*/i, "")}
                </a>
              );
            })}
          </div>
        </div>

        {/* Team B (sapphire / right) */}
        <div className="flex-1 flex items-center justify-end gap-4 min-w-0">
          <div className="mr-auto pl-2">
            <BanStrip bans={sapphireBans} align="right" />
          </div>
          <div className="min-w-0 text-right">
            <div className="flex items-center justify-end gap-2">
              {winner === "sapphire" && <Spoiler id={`match:${matchId}`} replace="" reveal={false}><WinBadge /></Spoiler>}
              {sapphireTeamName ? (
                <Link
                  to={`/team/${encodeURIComponent(sapphireTeamName)}`}
                  className="block text-blue-200 text-2xl font-bold uppercase hover:underline truncate"
                >
                  <Spoiler id={`match:${matchId}`} replace="Team ?">{sapphireTeamName}</Spoiler>
                </Link>
              ) : (
                <span className="block text-blue-200 text-2xl font-bold uppercase">{__dlnsSiteText("frontend_components.MatchHeader_Sapphire_2")}</span>
              )}
              {sapphireTeamName ? (
                <TeamLogo name={sapphireTeamName} size="h-9 w-9" rounded="rounded-md" priority />
              ) : null}
            </div>
            <div className="text-sm text-blue-100/80 mt-0.5 whitespace-nowrap">
              <span className="text-blue-400 font-semibold">
                <Spoiler id={`match:${matchId}`} replace="? souls">{sapphireSouls.toLocaleString()}{__dlnsSiteText("frontend_components.MatchHeader_souls_2")}</Spoiler>
              </span>
              <span className="text-gray-500 mx-2">·</span>
              <span className="text-green-400 font-semibold">
                {sapphireKda.k}
              </span>
              <span className="text-gray-500"> / </span>
              <span className="text-red-400">{sapphireKda.d}</span>
              <span className="text-gray-500"> / </span>
              <span className="text-orange-400">{sapphireKda.a}</span>
            </div>
          </div>
      </div>
      </div>
      </Spoiler>
      </div>

      {/* ===== Mobile header (matches attached design) ===== */}
      <div className="lg:hidden">
        {/* Top: event label */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 pt-4 pb-3 border-b border-border-dashed">
          <a
            href={weekUrl || seriesUrl}
            className="text-[13px] font-heading font-medium tracking-[.04em] uppercase text-cyan-300 hover:text-cyan-200 transition-colors flex items-center gap-1.5 min-w-0"
          >
            <span className="truncate">
              {weekLabel}
              {setTitle ? <span className="text-cyan-300/70"> • {setTitle}</span> : null}
            </span>
            <span aria-hidden="true" className="shrink-0">→</span>
          </a>
          <span className="flex items-center gap-2 shrink-0">
            <span className="text-[12px] font-body font-normal text-muted">{date}</span>
            {vodUrl ? (
              <a
                href={vodUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={__dlnsSiteText("frontend_components.MatchHeader_Watch_the_match_VOD_2")}
                className="text-[12px] font-heading font-semibold tracking-[.02em] flex items-center gap-1 text-red-400/90 hover:text-accent transition-colors"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5v14l11-7z" />
                </svg>{__dlnsSiteText("frontend_components.MatchHeader_VOD")}</a>
            ) : null}
            <ReplayButton matchId={matchId} compact />
          </span>
        </div>

        {/* Teams stacked */}
        <Spoiler id={`match:${matchId}`} inline={false} replace="Match results hidden — click to reveal">
        <div className="px-5 py-5 bg-gradient-to-b from-amber-950/40 via-gray-900/60 to-blue-950/40 space-y-5">
          {/* Team A (amber / left) */}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {amberTeamName ? (
                <TeamLogo name={amberTeamName} size="h-7 w-7" rounded="rounded" priority />
              ) : null}
              {amberTeamName ? (
                <Link
                  to={`/team/${encodeURIComponent(amberTeamName)}`}
                  className="block text-amber-50 text-xl font-bold uppercase hover:underline truncate"
                >
                  <Spoiler id={`match:${matchId}`} replace="Team ?">{amberTeamName}</Spoiler>
                </Link>
              ) : (
                <span className="block text-amber-300 text-xl font-bold uppercase">{__dlnsSiteText("frontend_components.MatchHeader_Amber")}</span>
              )}
              {winner === "amber" && <Spoiler id={`match:${matchId}`} replace="" reveal={false}><WinBadge /></Spoiler>}
            </div>
            <div className="text-[13px] text-amber-100/80 mt-0.5 whitespace-nowrap">
                <span className="text-amber-300 font-semibold"><Spoiler id={`match:${matchId}`} replace="? souls">{amberSouls.toLocaleString()}{__dlnsSiteText("frontend_components.MatchHeader_souls_3")}</Spoiler></span>
                <span className="text-gray-500 mx-1.5">·</span>
                <span className="text-green-400 font-semibold">{amberKda.k}</span>
                <span className="text-gray-500"> / </span>
                <span className="text-red-400">{amberKda.d}</span>
                <span className="text-gray-500"> / </span>
                <span className="text-orange-400">{amberKda.a}</span>
              </div>
          </div>

          {/* Team B (sapphire / right) */}
          <div className="min-w-0 text-right">
            <div className="flex items-center justify-end gap-2">
              {winner === "sapphire" && <Spoiler id={`match:${matchId}`} replace="" reveal={false}><WinBadge /></Spoiler>}
              {sapphireTeamName ? (
                <Link
                  to={`/team/${encodeURIComponent(sapphireTeamName)}`}
                  className="block text-blue-200 text-xl font-bold uppercase hover:underline truncate"
                >
                  <Spoiler id={`match:${matchId}`} replace="Team ?">{sapphireTeamName}</Spoiler>
                </Link>
              ) : (
                <span className="block text-blue-200 text-xl font-bold uppercase">{__dlnsSiteText("frontend_components.MatchHeader_Sapphire")}</span>
              )}
              {sapphireTeamName ? (
                <TeamLogo name={sapphireTeamName} size="h-7 w-7" rounded="rounded" priority />
              ) : null}
            </div>
            <div className="text-[13px] text-blue-100/80 mt-0.5 whitespace-nowrap">
                <span className="text-blue-400 font-semibold"><Spoiler id={`match:${matchId}`} replace="? souls">{sapphireSouls.toLocaleString()}{__dlnsSiteText("frontend_components.MatchHeader_souls_4")}</Spoiler></span>
                <span className="text-gray-500 mx-1.5">·</span>
                <span className="text-green-400 font-semibold">{sapphireKda.k}</span>
                <span className="text-gray-500"> / </span>
                <span className="text-red-400">{sapphireKda.d}</span>
                <span className="text-gray-500"> / </span>
                <span className="text-orange-400">{sapphireKda.a}</span>
              </div>
          </div>
        </div>
        </Spoiler>

        {/* Game pills */}
        <div className="flex items-center justify-center gap-2 px-5 py-3 border-t border-border-dashed">
          {games.map((g) => {
            const gameNum = typeof g === "object" ? g.game : g;
            const gameMatchId = typeof g === "object" ? g.matchId : null;
            const active = gameNum === activeGame;
            return (
              <a
                key={gameNum}
                href={gameMatchId ? `/match/${gameMatchId}` : "#"}
                className={`px-4 py-1.5 text-xs font-heading font-semibold tracking-[.03em] rounded-full transition-colors ${
                  active
                    ? "bg-accent-secondary-bg-strong border border-accent-secondary-border text-accent-secondary-light"
                    : "bg-transparent border border-border text-dim hover:bg-white/5"
                }`}
              >{__dlnsSiteText("frontend_components.MatchHeader_GAME")}{String(gameNum).replace(/^Game\s*/i, "")}
              </a>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function WinBadge() {
  return (
    <span className="px-2.5 py-0.5 text-[11px] font-heading font-semibold tracking-[.05em] rounded-full bg-success-bg border border-success-border text-success shrink-0">{__dlnsSiteText("frontend_components.MatchHeader_WIN")}</span>
  );
}
