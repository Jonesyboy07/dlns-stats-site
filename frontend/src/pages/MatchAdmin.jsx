import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useEffect, useMemo, useState } from 'react';

const API_BASE = '';

const emptyMatch = () => ({ match_id: '', winner: '', game: '', skip: false, forfeit: false });
const emptySet = () => ({ set_title: '', team_a: '', team_b: '', vod_link: '', region: '', matches: [emptyMatch()] });

const formatDuration = (s) => {
  const num = Number(s);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const mins = Math.floor(num / 60);
  const secs = Math.floor(num % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

const formatStart = (iso) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return '—';
  }
};

const readJsonOrThrow = async (res, fallbackMessage) => {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text();
    if (text.toLowerCase().includes('<!doctype') || text.toLowerCase().includes('<html')) {
      throw new Error('Request returned HTML (likely login redirect). Sign in again on this host and retry.');
    }
    throw new Error(text || fallbackMessage);
  }

  const data = await res.json();
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || fallbackMessage);
  }
  return data;
};

export function MatchAdmin() {
  const [mode, setMode] = useState('bulk');

  const [title, setTitle] = useState('Night Shift');
  const [week, setWeek] = useState('');
  const [vodLinks, setVodLinks] = useState([{ title: '', url: '' }]);
  const [sets, setSets] = useState([emptySet()]);

  const addVodLink = () => setVodLinks((prev) => [...prev, { title: '', url: '' }]);
  const removeVodLink = (i) => setVodLinks((prev) => prev.filter((_, idx) => idx !== i));
  const updateVodLink = (i, field, value) =>
    setVodLinks((prev) => prev.map((v, idx) => (idx === i ? { ...v, [field]: value } : v)));

  const [submitting, setSubmitting] = useState(false);
  const [jobId, setJobId] = useState('');
  const [jobState, setJobState] = useState(null);
  const [queuedMatchIds, setQueuedMatchIds] = useState([]);
  const [queueStatus, setQueueStatus] = useState([]);
  const [queueError, setQueueError] = useState('');
  const [error, setError] = useState('');
  const [backfillingNames, setBackfillingNames] = useState(false);
  const [backfillNotice, setBackfillNotice] = useState('');
  const [backfillingItems, setBackfillingItems] = useState(false);
  const [backfillItemsNotice, setBackfillItemsNotice] = useState('');
  const [backfillItemsJobId, setBackfillItemsJobId] = useState(null);
  const [previews, setPreviews] = useState({});

  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState('');
  const [matchTree, setMatchTree] = useState([]);
  const [expanded, setExpanded] = useState({});
  const [selectedMatchId, setSelectedMatchId] = useState('');
  const [editForm, setEditForm] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [addingMatchKey, setAddingMatchKey] = useState('');
  const [editNotice, setEditNotice] = useState('');

  const totalMatches = useMemo(
    () => sets.reduce((sum, s) => sum + (s.matches?.length || 0), 0),
    [sets],
  );

  const updateSet = (index, updater) => {
    setSets((prev) => prev.map((s, i) => (i === index ? updater(s) : s)));
  };

  const addSet = () => setSets((prev) => [...prev, emptySet()]);

  const removeSet = (index) => {
    setSets((prev) => {
      if (prev.length === 1) return prev;
      return prev.filter((_, i) => i !== index);
    });
    setPreviews((prev) => {
      const next = {};
      Object.entries(prev).forEach(([key, value]) => {
        const [setIdx] = key.split(':').map(Number);
        if (setIdx !== index) next[key] = value;
      });
      return next;
    });
  };

  const addMatchRow = (setIndex) => {
    updateSet(setIndex, (s) => ({ ...s, matches: [...s.matches, emptyMatch()] }));
  };

  const removeMatchRow = (setIndex, matchIndex) => {
    updateSet(setIndex, (s) => {
      if (s.matches.length === 1) return s;
      return { ...s, matches: s.matches.filter((_, i) => i !== matchIndex) };
    });
    setPreviews((prev) => {
      const next = { ...prev };
      delete next[`${setIndex}:${matchIndex}`];
      return next;
    });
  };

  const loadPreview = async (setIndex, matchIndex) => {
    const key = `${setIndex}:${matchIndex}`;
    const rawId = sets?.[setIndex]?.matches?.[matchIndex]?.match_id;
    const matchId = Number(rawId);
    if (!Number.isFinite(matchId)) {
      setPreviews((prev) => ({
        ...prev,
        [key]: { loading: false, error: 'Enter a valid numeric match ID first.', data: null },
      }));
      return;
    }

    setPreviews((prev) => ({ ...prev, [key]: { loading: true, error: '', data: null } }));
    try {
      const res = await fetch(`${API_BASE}/admin/match/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ match_id: matchId }),
      });
      const data = await readJsonOrThrow(res, 'Preview failed');
      setPreviews((prev) => ({
        ...prev,
        [key]: { loading: false, error: '', data: data.preview },
      }));
    } catch (err) {
      setPreviews((prev) => ({
        ...prev,
        [key]: { loading: false, error: err?.message || 'Preview failed', data: null },
      }));
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    const queueForRetry = e.nativeEvent.submitter?.value === 'retry';
    setError('');
    setJobState(null);
    setQueuedMatchIds([]);
    setQueueStatus([]);
    setQueueError('');

    for (let setIndex = 0; setIndex < sets.length; setIndex += 1) {
      const setItem = sets[setIndex];
      const teamA = (setItem.team_a || '').trim();
      const teamB = (setItem.team_b || '').trim();
      const allowed = new Set(['team a', 'team b', 'a', 'b', teamA.toLowerCase(), teamB.toLowerCase()]);

      for (let matchIndex = 0; matchIndex < (setItem.matches || []).length; matchIndex += 1) {
        const match = setItem.matches[matchIndex];
        const hasMatchId = String(match.match_id || '').trim();
        if (!hasMatchId && !match.skip) continue;

        const winner = (match.winner || '').trim();
        if (!winner) {
          setError(`Set ${setIndex + 1}, match ${matchIndex + 1}: winner is required.`);
          return;
        }

        if (!allowed.has(winner.toLowerCase())) {
          setError(
            `Set ${setIndex + 1}, match ${matchIndex + 1}: winner must be Team A, Team B, A, B, or exact team names (${teamA}/${teamB}).`,
          );
          return;
        }
      }
    }

    const payload = {
      title: title.trim(),
      week: week !== '' ? Number(week) : null,
      vod_links: vodLinks.filter((v) => v.url.trim()).map((v) => ({ title: v.title.trim(), url: v.url.trim() })),
      sets: sets.map((s) => ({
        set_title: (s.set_title || '').trim(),
        team_a: s.team_a.trim(),
        team_b: s.team_b.trim(),
        vod_link: (s.vod_link || '').trim(),
        region: (s.region || '').trim(),
        matches: s.matches
          .filter((m) => m.skip || m.forfeit || String(m.match_id || '').trim())
          .map((m, idx) => ({
            match_id: (m.skip || m.forfeit) && !String(m.match_id || '').trim() ? null : Number(m.match_id),
            winner: m.winner.trim(),
            game: m.game.trim() || `Game ${idx + 1}`,
            skip: m.skip || false,
            forfeit: m.forfeit || false,
          })),
      })),
    };

    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/admin/match/${queueForRetry ? 'requeue' : 'bulk-submit'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await readJsonOrThrow(res, 'Submit failed');
      setJobId(data.job_id || '');
      if (queueForRetry) setQueuedMatchIds(data.match_ids);
      setJobState({
        status: 'queued',
        message: queueForRetry ? `Queued ${data.match_ids.length} match(es) for persistent retry.` : 'Queued',
      });
    } catch (err) {
      setError(err?.message || 'Submit failed');
    } finally {
      setSubmitting(false);
    }
  };

  const backfillUnknownNames = async () => {
    setBackfillNotice('');
    setBackfillingNames(true);
    try {
      const res = await fetch(`${API_BASE}/admin/match/backfill-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      const data = await readJsonOrThrow(res, 'Backfill failed');
      const remaining = Number(data.remaining || 0);
      const updated = Number(data.updated || 0);
      const checked = Number(data.checked || 0);
      setBackfillNotice(`Checked ${checked} accounts, updated ${updated}, remaining ${remaining}.`);
    } catch (err) {
      setBackfillNotice(err?.message || 'Backfill failed');
    } finally {
      setBackfillingNames(false);
    }
  };

  const backfillItems = async () => {
    setBackfillItemsNotice('');
    setBackfillItemsJobId(null);
    setBackfillingItems(true);
    try {
      const res = await fetch(`${API_BASE}/admin/match/backfill-items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      const data = await readJsonOrThrow(res, 'Backfill items failed');
      if (!data.job_id) {
        setBackfillItemsNotice(data.message || 'No matches need backfilling.');
        setBackfillingItems(false);
        return;
      }
      setBackfillItemsJobId(data.job_id);
      setBackfillItemsNotice(`Queued — ${data.total} matches to process…`);
    } catch (err) {
      setBackfillItemsNotice(err?.message || 'Backfill items failed');
      setBackfillingItems(false);
    }
  };

  useEffect(() => {
    if (!backfillItemsJobId) return undefined;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/admin/match/job/${backfillItemsJobId}`, { credentials: 'include' });
        const data = await readJsonOrThrow(res, 'Job status failed');
        setBackfillItemsNotice(data.message || '');
        if (data.status === 'done' || data.status === 'error') {
          clearInterval(timer);
          setBackfillingItems(false);
          setBackfillItemsJobId(null);
        }
      } catch { /* ignore polling errors */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [backfillItemsJobId]);

  useEffect(() => {
    if (!jobId) return undefined;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/admin/match/job/${jobId}`, {
          credentials: 'include',
        });
        const data = await readJsonOrThrow(res, 'Job status failed');
        setJobState(data);

        if (data.status === 'done' || data.status === 'error') {
          clearInterval(timer);
        }
      } catch {
        // polling errors are ignored to keep UI responsive while backend recovers
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [jobId]);

  useEffect(() => {
    if (!queuedMatchIds.length) return undefined;
    let active = true;
    const refresh = async () => {
      try {
        const statuses = await Promise.all(queuedMatchIds.map(async (id) => {
          const res = await fetch(`${API_BASE}/admin/match/requeue/${id}`, {
            credentials: 'include', headers: { Accept: 'application/json' },
          });
          return readJsonOrThrow(res, 'Queue status failed');
        }));
        if (active) {
          setQueueStatus(statuses);
          setQueueError('');
        }
      } catch (err) {
        if (active) setQueueError(err?.message || 'Queue status failed');
      }
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [queuedMatchIds]);

  const toggleExpand = (key) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const hydrateSelectedFromTree = (seriesList, targetMatchId) => {
    if (!targetMatchId) return;
    for (const series of seriesList) {
      for (const weekNode of series.weeks || []) {
        for (const game of weekNode.games || []) {
          for (const match of game.matches || []) {
            if (String(match.match_id) === String(targetMatchId)) {
              setEditForm({
                original_match_id: match.match_id,
                match_id: match.match_id,
                series_title: match.context?.series_title || '',
                week: match.context?.week || '',
                vod_link: match.context?.vod_link || '',
                match_vod: match.context?.match_vod || '',
                region: match.context?.region || '',
                team_a: match.context?.team_a || '',
                team_b: match.context?.team_b || '',
                game_label: match.context?.game_label || '',
                set_title: match.context?.set_title || '',
                team_a_side: Number(match.team_a_side ?? 0),
                winner_team: match.winner_team || 'team_a',
                forfeit: !!match.forfeit,
              });
              return;
            }
          }
        }
      }
    }
  };

  const loadMatchTree = async () => {
    setTreeLoading(true);
    setTreeError('');
    try {
      const res = await fetch(`${API_BASE}/admin/match/tree`, { credentials: 'include' });
      const data = await readJsonOrThrow(res, 'Failed to load match tree');
      const seriesList = data.series || [];
      setMatchTree(seriesList);
      hydrateSelectedFromTree(seriesList, selectedMatchId);
    } catch (err) {
      setTreeError(err?.message || 'Failed to load match tree');
    } finally {
      setTreeLoading(false);
    }
  };

  useEffect(() => {
    if (mode === 'edit') loadMatchTree();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const selectMatch = (match) => {
    setSelectedMatchId(String(match.match_id));
    setEditNotice('');
    setEditForm({
      original_match_id: match.match_id,
      match_id: match.match_id,
      series_title: match.context?.series_title || '',
      week: match.context?.week || '',
      vod_link: match.context?.vod_link || '',
      match_vod: match.context?.match_vod || '',
      region: match.context?.region || '',
      team_a: match.context?.team_a || '',
      team_b: match.context?.team_b || '',
      game_label: match.context?.game_label || '',
      set_title: match.context?.set_title || '',
      team_a_side: Number(match.team_a_side ?? 0),
      winner_team: match.winner_team || 'team_a',
      forfeit: !!match.forfeit,
    });
  };

  const addMatchInEditor = async (series, weekNode, game, gameKey) => {
    setEditNotice('');
    setAddingMatchKey(gameKey);
    const nextGameNumber = (game.matches?.length || 0) + 1;
    try {
      const res = await fetch(`${API_BASE}/admin/match/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          series_title: series.title || '',
          week: weekNode.week ?? null,
          vod_link: weekNode.vod_link || '',
          match_vod: game.match_vod || '',
          region: game.region || '',
          set_title: game.title || '',
          team_a: game.team_a || '',
          team_b: game.team_b || '',
          game_label: `Game ${nextGameNumber}`,
          team_a_side: 0,
          winner_team: 'team_a',
        }),
      });
      const data = await readJsonOrThrow(res, 'Failed to add match');
      const created = data?.created;
      if (!created) throw new Error('Match created but response was missing payload');

      setSelectedMatchId(String(created.match_id));
      setEditForm({
        original_match_id: created.match_id,
        match_id: created.match_id,
        series_title: created.series_title || '',
        week: created.week ?? '',
        vod_link: created.vod_link || '',
        match_vod: created.match_vod || '',
        region: created.region || '',
        team_a: created.team_a || '',
        team_b: created.team_b || '',
        game_label: created.game_label || '',
        set_title: created.set_title || '',
        team_a_side: Number(created.team_a_side ?? 0),
        winner_team: created.winner_team || 'team_a',
        forfeit: !!created.forfeit,
      });
      setEditNotice(`Added placeholder match ${created.match_id}. You can now edit and save details.`);
      await loadMatchTree();
    } catch (err) {
      setEditNotice(err?.message || 'Failed to add match');
    } finally {
      setAddingMatchKey('');
    }
  };

  const saveEdit = async (e) => {
    e.preventDefault();
    if (!editForm) return;
    const rawMatchId = String(editForm.match_id ?? '').trim();
    if (!rawMatchId && !editForm.forfeit) {
      setEditNotice('Match ID is required unless this match is marked as forfeited.');
      return;
    }
    const parsedMatchId = rawMatchId ? Number(rawMatchId) : null;
    if (rawMatchId && !Number.isFinite(parsedMatchId)) {
      setEditNotice('Match ID must be numeric when provided.');
      return;
    }
    const originalMatchId = Number(editForm.original_match_id ?? editForm.match_id);
    if (!Number.isFinite(originalMatchId)) {
      setEditNotice('Original match ID is invalid. Reload the match and try again.');
      return;
    }
    setEditSaving(true);
    setEditNotice('');
    try {
      const res = await fetch(`${API_BASE}/admin/match/edit`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ...editForm,
          original_match_id: originalMatchId,
          match_id: parsedMatchId,
          week: Number(editForm.week),
          team_a_side: Number(editForm.team_a_side),
          winner_team: editForm.winner_team,
          set_title: editForm.set_title || '',
          forfeit: !!editForm.forfeit,
        }),
      });
      const data = await readJsonOrThrow(res, 'Failed to save match edit');
      if (data?.updated?.match_id != null) {
        setSelectedMatchId(String(data.updated.match_id));
        setEditForm((prev) => (prev ? { ...prev, original_match_id: data.updated.match_id, match_id: data.updated.match_id } : prev));
      }
      setEditNotice(`Saved changes for match ${data.updated?.match_id || editForm.match_id}.`);
      await loadMatchTree();
    } catch (err) {
      setEditNotice(err?.message || 'Failed to save match edit');
    } finally {
      setEditSaving(false);
    }
  };

  const renderBulkSubmit = () => (
    <>
      <div>
        <h1 className="text-2xl font-bold text-white">{__dlnsSiteText("frontend_pages.MatchAdmin_Bulk_Match_Submit")}</h1>
        <p className="text-sm text-gray-400 mt-1">{__dlnsSiteText("frontend_pages.MatchAdmin_Build_an_event_week_add_sets_then_enter_all_match")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={backfillUnknownNames}
            disabled={backfillingNames}
            className="text-xs px-3 py-2 rounded border border-amber-500/50 text-amber-200 hover:bg-amber-700/20 disabled:opacity-50"
          >
            {backfillingNames ? __dlnsSiteText("frontend_pages.MatchAdmin_Backfilling_Names") : __dlnsSiteText("frontend_pages.MatchAdmin_Backfill_Unknown_Names")}
          </button>
          <button
            type="button"
            onClick={backfillItems}
            disabled={backfillingItems}
            className="text-xs px-3 py-2 rounded border border-blue-500/50 text-blue-200 hover:bg-blue-700/20 disabled:opacity-50"
          >
            {backfillingItems ? __dlnsSiteText("frontend_pages.MatchAdmin_Backfilling_Items") : __dlnsSiteText("frontend_pages.MatchAdmin_Backfill_Missing_Items")}
          </button>
          {backfillNotice && (
            <div className="text-xs rounded border border-gray-700/60 bg-gray-900/40 px-3 py-2 text-gray-200">
              {backfillNotice}
            </div>
          )}
          {backfillItemsNotice && (
            <div className="text-xs rounded border border-gray-700/60 bg-gray-900/40 px-3 py-2 text-gray-200">
              {backfillItemsNotice}
            </div>
          )}
        </div>
      </div>

      <form onSubmit={submit} className="space-y-6">
        <section className="rounded-xl border border-gray-700/60 bg-gray-800/20 p-4 md:p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white uppercase tracking-wider">{__dlnsSiteText("frontend_pages.MatchAdmin_Event_Details")}</h2>
          <div className="grid md:grid-cols-3 gap-3">
            <label className="space-y-1 text-sm">
              <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Title")}</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_Night_Shift")}
                required
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Week_2")}<span className="text-gray-500 font-normal"></span></span>
              <input
                type="number"
                value={week}
                onChange={(e) => setWeek(e.target.value)}
                className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                placeholder="34"
              />
            </label>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_VOD_Links")}<span className="text-gray-500 font-normal"></span></span>
              <button
                type="button"
                onClick={addVodLink}
                className="text-xs px-2 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/20"
              >{__dlnsSiteText("frontend_pages.MatchAdmin_Add_VOD_Link")}</button>
            </div>
            {vodLinks.map((vl, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 items-center">
                <input
                  value={vl.title}
                  onChange={(e) => updateVodLink(i, 'title', e.target.value)}
                  className="col-span-3 bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_Day_1")}
                />
                <input
                  value={vl.url}
                  onChange={(e) => updateVodLink(i, 'url', e.target.value)}
                  className="col-span-8 bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_https")}
                />
                {vodLinks.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeVodLink(i)}
                    className="col-span-1 text-xs px-2 py-2 rounded border border-red-600/40 text-red-300 hover:bg-red-700/20"
                    title={__dlnsSiteText("frontend_pages.MatchAdmin_Remove")}
                  >{__dlnsSiteText("frontend_pages.MatchAdmin_X")}</button>
                )}
              </div>
            ))}
          </div>
        </section>

        {sets.map((setItem, setIndex) => (
          <section key={setIndex} className="rounded-xl border border-gray-700/60 bg-gray-800/20 p-4 md:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white uppercase tracking-wider">{__dlnsSiteText("frontend_pages.MatchAdmin_Set")}{setIndex + 1}</h2>
              <button
                type="button"
                onClick={() => removeSet(setIndex)}
                className="text-xs px-2 py-1 rounded border border-red-600/40 text-red-300 hover:bg-red-700/20"
              >{__dlnsSiteText("frontend_pages.MatchAdmin_Remove_Set")}</button>
            </div>

            <div className="grid md:grid-cols-2 gap-3">
              <label className="space-y-1 text-sm md:col-span-2">
                <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Set_Title")}<span className="text-gray-500 font-normal"></span></span>
                <input
                  value={setItem.set_title || ''}
                  onChange={(e) => updateSet(setIndex, (s) => ({ ...s, set_title: e.target.value }))}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_e_g_Grand_Finals")}
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_A")}</span>
                <input
                  value={setItem.team_a}
                  onChange={(e) => updateSet(setIndex, (s) => ({ ...s, team_a: e.target.value }))}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_Team_A_2")}
                  required
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_B")}</span>
                <input
                  value={setItem.team_b}
                  onChange={(e) => updateSet(setIndex, (s) => ({ ...s, team_b: e.target.value }))}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_Team_B_2")}
                  required
                />
              </label>
              <label className="space-y-1 text-sm md:col-span-2">
                <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Set_VOD_Link")}</span>
                <input
                  value={setItem.vod_link || ''}
                  onChange={(e) => updateSet(setIndex, (s) => ({ ...s, vod_link: e.target.value }))}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_https_2")}
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Region")}<span className="text-gray-500 font-normal"></span></span>
                <select
                  value={setItem.region || ''}
                  onChange={(e) => updateSet(setIndex, (s) => ({ ...s, region: e.target.value }))}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                >
                  <option value="">—</option>
                  <option value="NA">{__dlnsSiteText("frontend_pages.MatchAdmin_NA")}</option>
                  <option value="EU">{__dlnsSiteText("frontend_pages.MatchAdmin_EU")}</option>
                </select>
              </label>
            </div>

            <div className="space-y-2">
              {setItem.matches.map((match, matchIndex) => (
                <div key={matchIndex} className={`rounded-lg border p-3 space-y-3 ${match.forfeit ? 'border-orange-700/50 bg-orange-900/10' : match.skip ? 'border-yellow-700/50 bg-yellow-900/10' : 'border-gray-700/60 bg-gray-900/40'}`}>
                  <div className="grid md:grid-cols-12 gap-2 items-end">
                    <label className="md:col-span-4 space-y-1 text-sm">
                      <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Match_ID")}</span>
                      <input
                        value={match.match_id}
                        onChange={(e) => updateSet(setIndex, (s) => ({
                          ...s,
                          matches: s.matches.map((m, i) => (i === matchIndex ? { ...m, match_id: e.target.value } : m)),
                        }))}
                        className={`w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white ${(match.skip || match.forfeit) ? 'opacity-50' : ''}`}
                        placeholder={match.forfeit ? __dlnsSiteText("frontend_pages.MatchAdmin_Forfeited_no_ID") : match.skip ? __dlnsSiteText("frontend_pages.MatchAdmin_N_A_no_ID") : '75968492'}
                        required={!match.skip && !match.forfeit}
                      />
                    </label>
                    <label className="md:col-span-4 space-y-1 text-sm">
                      <span className="text-gray-300">{match.forfeit ? <span className="text-orange-400">{__dlnsSiteText("frontend_pages.MatchAdmin_Winner_forfeited_match")}</span> : match.skip ? <span className="text-yellow-400">{__dlnsSiteText("frontend_pages.MatchAdmin_Winner_N_A_match")}</span> : __dlnsSiteText("frontend_pages.MatchAdmin_Winner_required")}</span>
                      <select
                        value={match.winner}
                        onChange={(e) => updateSet(setIndex, (s) => ({
                          ...s,
                          matches: s.matches.map((m, i) => (i === matchIndex ? { ...m, winner: e.target.value } : m)),
                        }))}
                        className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                        required
                      >
                        <option value="" className="text-gray-500">{__dlnsSiteText("frontend_pages.MatchAdmin_Select_winner")}</option>
                        <option value="Team A">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_A_3")}{setItem.team_a ? ` (${setItem.team_a})` : ''}</option>
                        <option value="Team B">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_B_3")}{setItem.team_b ? ` (${setItem.team_b})` : ''}</option>
                      </select>
                    </label>
                    <label className="md:col-span-3 space-y-1 text-sm">
                      <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Game_Label")}</span>
                      <input
                        value={match.game}
                        onChange={(e) => updateSet(setIndex, (s) => ({
                          ...s,
                          matches: s.matches.map((m, i) => (i === matchIndex ? { ...m, game: e.target.value } : m)),
                        }))}
                        className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                        placeholder={`Game ${matchIndex + 1}`}
                      />
                    </label>
                    <div className="md:col-span-1 flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={() => loadPreview(setIndex, matchIndex)}
                        className="text-xs px-2 py-2 rounded border border-indigo-500/40 text-indigo-300 hover:bg-indigo-700/20"
                        title={__dlnsSiteText("frontend_pages.MatchAdmin_Load_preview")}
                      >{__dlnsSiteText("frontend_pages.MatchAdmin_Preview_2")}</button>
                      <button
                        type="button"
                        onClick={() => updateSet(setIndex, (s) => ({
                          ...s,
                          matches: s.matches.map((m, i) => (i === matchIndex ? { ...m, skip: !m.skip, forfeit: false } : m)),
                        }))}
                        className={`text-xs px-2 py-2 rounded border ${match.skip ? 'border-yellow-500/60 bg-yellow-900/30 text-yellow-300' : 'border-yellow-700/40 text-yellow-600 hover:bg-yellow-900/20'}`}
                        title={match.skip ? __dlnsSiteText("frontend_pages.MatchAdmin_Mark_as_fetchable_2") : __dlnsSiteText("frontend_pages.MatchAdmin_Mark_as_N_A_skip_API_fetch")}
                      >{__dlnsSiteText("frontend_pages.MatchAdmin_N_A")}</button>
                      <button
                        type="button"
                        onClick={() => updateSet(setIndex, (s) => ({
                          ...s,
                          matches: s.matches.map((m, i) => (i === matchIndex ? { ...m, forfeit: !m.forfeit, skip: false } : m)),
                        }))}
                        className={`text-xs px-2 py-2 rounded border ${match.forfeit ? 'border-orange-500/60 bg-orange-900/30 text-orange-300' : 'border-orange-700/40 text-orange-600 hover:bg-orange-900/20'}`}
                        title={match.forfeit ? __dlnsSiteText("frontend_pages.MatchAdmin_Mark_as_fetchable") : __dlnsSiteText("frontend_pages.MatchAdmin_Mark_as_forfeited_no_match_data")}
                      >{__dlnsSiteText("frontend_pages.MatchAdmin_FF_2")}</button>
                      <button
                        type="button"
                        onClick={() => removeMatchRow(setIndex, matchIndex)}
                        className="text-xs px-2 py-2 rounded border border-red-600/40 text-red-300 hover:bg-red-700/20"
                        title={__dlnsSiteText("frontend_pages.MatchAdmin_Remove_match")}
                      >{__dlnsSiteText("frontend_pages.MatchAdmin_X_2")}</button>
                    </div>
                  </div>

                  {(() => {
                    const key = `${setIndex}:${matchIndex}`;
                    const preview = previews[key];
                    if (!preview) return null;
                    if (preview.loading) {
                      return <div className="text-xs text-blue-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Loading_preview")}</div>;
                    }
                    if (preview.error) {
                      return (
                        <div className="text-xs text-red-300 bg-red-900/20 border border-red-700/40 rounded px-3 py-2">
                          {preview.error}
                        </div>
                      );
                    }
                    if (!preview.data) return null;

                    const p = preview.data;
                    const winnerLabel =
                      p.winning_team === 0 ? 'Amber' : p.winning_team === 1 ? 'Sapphire' : 'Unknown';
                    const amberCount = (p.players || []).filter((pl) => pl.team === 0).length;
                    const sapphireCount = (p.players || []).filter((pl) => pl.team === 1).length;

                    return (
                      <div className="text-xs rounded border border-emerald-600/30 bg-emerald-900/10 px-3 py-2">
                        <div className="text-emerald-200 font-semibold mb-1">{__dlnsSiteText("frontend_pages.MatchAdmin_Preview")}</div>
                        <div className="grid md:grid-cols-4 gap-2 text-gray-200">
                          <div>{__dlnsSiteText("frontend_pages.MatchAdmin_Match_2")}<span className="text-white">{p.match_id}</span></div>
                          <div>{__dlnsSiteText("frontend_pages.MatchAdmin_Winner_2")}<span className="text-white">{winnerLabel}</span></div>
                          <div>{__dlnsSiteText("frontend_pages.MatchAdmin_Duration")}<span className="text-white">{formatDuration(p.duration_s)}</span></div>
                          <div>{__dlnsSiteText("frontend_pages.MatchAdmin_Start")}<span className="text-white">{formatStart(p.start_time)}</span></div>
                        </div>
                        <div className="mt-1 text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Players_Amber")}{amberCount}{__dlnsSiteText("frontend_pages.MatchAdmin_Sapphire")}{sapphireCount}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => addMatchRow(setIndex)}
              className="text-xs px-3 py-2 rounded border border-blue-500/40 text-blue-300 hover:bg-blue-600/20"
            >{__dlnsSiteText("frontend_pages.MatchAdmin_Add_Match")}</button>
          </section>
        ))}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={addSet}
            className="px-3 py-2 rounded-lg border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/20"
          >{__dlnsSiteText("frontend_pages.MatchAdmin_Add_Set")}</button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold disabled:opacity-50"
          >
            {submitting ? __dlnsSiteText("frontend_pages.MatchAdmin_Submitting") : __dlnsSiteText("frontend_pages.MatchAdmin_Submit_value1_Matches", { value1: `${totalMatches}` })}
          </button>
          <button
            type="submit"
            value="retry"
            disabled={submitting}
            className="px-4 py-2 rounded-lg border border-blue-500/40 text-blue-300 hover:bg-blue-600/20 disabled:opacity-50"
          >{__dlnsSiteText("frontend_pages.MatchAdmin_Queue_matches_for_retry")}</button>
        </div>
      </form>

      {error && (
        <div className="rounded-lg border border-red-600/40 bg-red-900/20 text-red-300 px-4 py-3 text-sm">
          {error}
        </div>
      )}

      {jobState && (
        <div className="rounded-lg border border-gray-700 bg-gray-900/40 px-4 py-3 text-sm">
          <div className="font-semibold text-white">{__dlnsSiteText("frontend_pages.MatchAdmin_Job_Status")}{jobState.status}</div>
          <div className="text-gray-300 mt-1">{jobState.message}</div>
          {queueStatus.map((item) => (
            <div key={item.match_id} className="text-gray-300 mt-1">
              {item.match_id}: {item.status} ({item.attempts}{__dlnsSiteText("frontend_pages.MatchAdmin_attempts")}{item.message}
            </div>
          ))}
          {queueError && <div className="text-red-300 mt-1">{queueError}</div>}
        </div>
      )}
    </>
  );

  const renderEditMode = () => (
    <>
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">{__dlnsSiteText("frontend_pages.MatchAdmin_Match_Editor")}</h1>
          <p className="text-sm text-gray-400 mt-1">{__dlnsSiteText("frontend_pages.MatchAdmin_Pick_a_game_in_the_sidebar_event_week_set_change_")}</p>
        </div>
        <button
          type="button"
          onClick={loadMatchTree}
          className="text-xs px-3 py-2 rounded border border-blue-500/40 text-blue-300 hover:bg-blue-600/20"
        >{__dlnsSiteText("frontend_pages.MatchAdmin_Refresh_Tree")}</button>
      </div>

      <div className="grid md:grid-cols-12 gap-4">
        <aside className="scroll-thin md:col-span-4 rounded-xl border border-gray-700/60 bg-gray-800/20 p-3 max-h-[70vh] overflow-auto">
          {treeLoading && <div className="text-sm text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Loading_match_tree")}</div>}
          {treeError && <div className="text-sm text-red-300">{treeError}</div>}
          {!treeLoading && !treeError && matchTree.length === 0 && (
            <div className="text-sm text-gray-400">{__dlnsSiteText("frontend_pages.MatchAdmin_No_series_found_in_matches_json")}</div>
          )}

          <div className="space-y-2">
            {matchTree.map((series, si) => {
              const sKey = `s-${si}-${series.title}`;
              const sOpen = expanded[sKey] !== false;
              return (
                <div key={sKey} className="border border-gray-700/50 rounded-lg">
                  <button
                    type="button"
                    className="w-full text-left px-3 py-2 text-sm font-semibold text-white bg-gray-900/50"
                    onClick={() => toggleExpand(sKey)}
                  >
                    {sOpen ? '▾' : '▸'} {series.title || __dlnsSiteText("frontend_pages.MatchAdmin_Untitled_Series")}
                  </button>
                  {sOpen && (
                    <div className="p-2 space-y-2">
                      {(series.weeks || []).map((weekNode, wi) => {
                        const wKey = `${sKey}-w-${wi}-${weekNode.week}`;
                        const wOpen = expanded[wKey] === true;
                        return (
                          <div key={wKey} className="border border-gray-700/40 rounded">
                            <button
                              type="button"
                              className="w-full text-left px-2 py-1 text-xs text-gray-200 bg-gray-900/30"
                              onClick={() => toggleExpand(wKey)}
                            >
                              {wOpen ? '▾' : '▸'}{__dlnsSiteText("frontend_pages.MatchAdmin_Week_3")}{weekNode.week}
                            </button>
                            {wOpen && (
                              <div className="p-1 space-y-1">
                                {(weekNode.games || []).map((game, gi) => {
                                  const gKey = `${wKey}-g-${gi}`;
                                  const gOpen = expanded[gKey] !== false;
                                  const addingThisGame = addingMatchKey === gKey;
                                  return (
                                    <div key={gKey} className="border border-gray-700/30 rounded">
                                      <div className="w-full px-2 py-1 text-xs text-gray-300 bg-gray-900/20 flex items-center justify-between gap-2">
                                        <button
                                          type="button"
                                          className="text-left flex-1"
                                          onClick={() => toggleExpand(gKey)}
                                        >
                                          {gOpen ? '▾' : '▸'} {game.team_a}{__dlnsSiteText("frontend_pages.MatchAdmin_vs")}{game.team_b}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => addMatchInEditor(series, weekNode, game, gKey)}
                                          disabled={addingThisGame}
                                          className="px-2 py-0.5 rounded border border-emerald-600/40 text-emerald-300 hover:bg-emerald-700/20 disabled:opacity-50"
                                          title={__dlnsSiteText("frontend_pages.MatchAdmin_Add_match")}
                                        >
                                          {addingThisGame ? __dlnsSiteText("frontend_pages.MatchAdmin_Adding") : __dlnsSiteText("frontend_pages.MatchAdmin_Match")}
                                        </button>
                                      </div>
                                      {gOpen && (
                                        <div className="p-1 space-y-1">
                                          {(game.matches || []).map((match) => {
                                            const selected = String(selectedMatchId) === String(match.match_id);
                                            return (
                                              <button
                                                key={match.match_id}
                                                type="button"
                                                onClick={() => selectMatch(match)}
                                                className={`w-full text-left px-2 py-1 rounded text-xs border ${
                                                  selected
                                                    ? 'bg-blue-900/40 border-blue-500/50 text-blue-200'
                                                    : 'bg-gray-900/30 border-gray-700/40 text-gray-300 hover:bg-gray-900/50'
                                                }`}
                                              >
                                                #{match.match_id} - {match.game}{match.forfeit ? __dlnsSiteText("frontend_pages.MatchAdmin_FF") : ''}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        <section className="md:col-span-8 rounded-xl border border-gray-700/60 bg-gray-800/20 p-4 md:p-5">
          {!editForm && <div className="text-sm text-gray-400">{__dlnsSiteText("frontend_pages.MatchAdmin_Select_a_match_from_the_sidebar_to_edit")}</div>}

          {editForm && (
            <form onSubmit={saveEdit} className="space-y-4">
              <div className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.MatchAdmin_Editing_match")}{editForm.match_id}</div>
              <div className="grid md:grid-cols-2 gap-3">
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Match_ID_2")}</span>
                  <input
                    type="number"
                    value={editForm.match_id}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, match_id: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required={!editForm.forfeit}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Series_Title")}</span>
                  <input
                    value={editForm.series_title}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, series_title: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Week")}</span>
                  <input
                    type="number"
                    value={editForm.week}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, week: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required
                  />
                </label>
                <label className="space-y-1 text-sm md:col-span-2">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_VOD_Link")}<span className="text-gray-500 font-normal">{__dlnsSiteText("frontend_pages.MatchAdmin_week_level")}</span></span>
                  <input
                    value={editForm.vod_link}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, vod_link: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_https_3")}
                  />
                </label>
                <label className="space-y-1 text-sm md:col-span-2">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Match_VOD")}<span className="text-gray-500 font-normal">{__dlnsSiteText("frontend_pages.MatchAdmin_game_level")}</span></span>
                  <input
                    value={editForm.match_vod}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, match_vod: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_https_4")}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Region_2")}<span className="text-gray-500 font-normal"></span></span>
                  <select
                    value={editForm.region || ''}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, region: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="">—</option>
                    <option value="NA">{__dlnsSiteText("frontend_pages.MatchAdmin_NA_2")}</option>
                    <option value="EU">{__dlnsSiteText("frontend_pages.MatchAdmin_EU_2")}</option>
                  </select>
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_A_4")}</span>
                  <input
                    value={editForm.team_a}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, team_a: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_B_4")}</span>
                  <input
                    value={editForm.team_b}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, team_b: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Game_Label_2")}</span>
                  <input
                    value={editForm.game_label}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, game_label: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    required
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Set_Title_2")}<span className="text-gray-500 font-normal">{__dlnsSiteText("frontend_pages.MatchAdmin_optional")}</span></span>
                  <input
                    value={editForm.set_title || ''}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, set_title: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                    placeholder={__dlnsSiteText("frontend_pages.MatchAdmin_e_g_Upper_Bracket")}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_A_Side")}</span>
                  <select
                    value={String(editForm.team_a_side)}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, team_a_side: Number(e.target.value) }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="0">{__dlnsSiteText("frontend_pages.MatchAdmin_Amber_0")}</option>
                    <option value="1">{__dlnsSiteText("frontend_pages.MatchAdmin_Sapphire_1")}</option>
                  </select>
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Winner")}</span>
                  <select
                    value={editForm.winner_team || 'team_a'}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, winner_team: e.target.value }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="team_a">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_A_5")}{editForm.team_a || __dlnsSiteText("frontend_pages.MatchAdmin_Team_A_6")})</option>
                    <option value="team_b">{__dlnsSiteText("frontend_pages.MatchAdmin_Team_B_5")}{editForm.team_b || __dlnsSiteText("frontend_pages.MatchAdmin_Team_B_6")})</option>
                  </select>
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-gray-300">{__dlnsSiteText("frontend_pages.MatchAdmin_Forfeit")}</span>
                  <select
                    value={editForm.forfeit ? 'yes' : 'no'}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, forfeit: e.target.value === 'yes' }))}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="no">{__dlnsSiteText("frontend_pages.MatchAdmin_No")}</option>
                    <option value="yes">{__dlnsSiteText("frontend_pages.MatchAdmin_Yes")}</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold disabled:opacity-50"
                >
                  {editSaving ? __dlnsSiteText("frontend_pages.MatchAdmin_Saving") : __dlnsSiteText("frontend_pages.MatchAdmin_Save_Changes")}
                </button>
              </div>

              {editNotice && (
                <div className="rounded border border-gray-700/60 bg-gray-900/40 px-3 py-2 text-sm text-gray-200">
                  {editNotice}
                </div>
              )}
            </form>
          )}
        </section>
      </div>
    </>
  );

  return (
    <div className="w-full max-w-5xl mx-auto p-6 md:p-8 space-y-6">
      <div>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">{__dlnsSiteText("frontend_pages.MatchAdmin_Admin")}</p>
        <div className="flex flex-wrap gap-2 mt-2">
          <button
            type="button"
            onClick={() => setMode('bulk')}
            className={`px-3 py-2 rounded-lg border text-sm ${
              mode === 'bulk'
                ? 'border-blue-500/70 bg-blue-900/30 text-blue-200'
                : 'border-gray-700 text-gray-300 hover:bg-gray-800/40'
            }`}
          >{__dlnsSiteText("frontend_pages.MatchAdmin_Bulk_Submit")}</button>
          <button
            type="button"
            onClick={() => setMode('edit')}
            className={`px-3 py-2 rounded-lg border text-sm ${
              mode === 'edit'
                ? 'border-blue-500/70 bg-blue-900/30 text-blue-200'
                : 'border-gray-700 text-gray-300 hover:bg-gray-800/40'
            }`}
          >{__dlnsSiteText("frontend_pages.MatchAdmin_Edit_Matches")}</button>
        </div>
      </div>

      {mode === 'bulk' ? renderBulkSubmit() : renderEditMode()}
    </div>
  );
}
