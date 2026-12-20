import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useCallback, useEffect, useState } from 'react';

function formatDuration(totalSeconds) {
  let s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (d || h) parts.push(`${h}h`);
  if (d || h || m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

function formatBytes(bytes) {
  if (bytes == null) return 'N/A';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function formatDate(value) {
  if (!value) return 'N/A';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'N/A' : date.toLocaleString();
}

function formatCommit(c) {
  if (!c?.sha) return 'Unknown';
  const text = `${c.sha.slice(0, 7)}${c.subject ? ` - ${c.subject}` : ''}`;
  if (!c.url) return text;
  return (
    <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">
      {text}
    </a>
  );
}

function Stat({ label, value, description }) {
  return (
    <div className="rounded-xl border border-gray-700/60 bg-gray-800/30 p-5">
      <div className="text-xs uppercase tracking-wide text-gray-400">{label}</div>
      <div className="mt-1 break-words text-xl font-semibold text-white">{value}</div>
      {description && <p className="mt-2 text-xs leading-relaxed text-gray-400">{description}</p>}
    </div>
  );
}

const adminLinks = [
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Admin_hub"), href: '/react-admin' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Flask_admin"), href: '/admin/' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Bulk_match_submit"), href: '/admin/matches' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Brackets"), href: '/admin/brackets/' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Submitted_brackets"), href: '/admin/brackets/view' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Help_config"), href: '/react-admin/help-config' },
  { label: __dlnsSiteText("frontend_pages.SystemAdmin_Analytics"), href: '/admin/analytics' },
];

export default function SystemAdmin() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [restarting, setRestarting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [offsetS, setOffsetS] = useState(0);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/admin/api/system', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `Request failed (${res.status})`);
      setInfo(data);
      setOffsetS(0);
      setLastUpdated(Date.now());
      setError('');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  useEffect(() => {
    if (restarting) return undefined;
    const tick = setInterval(() => setOffsetS((v) => v + 1), 1000);
    const refresh = setInterval(() => load().catch((err) => setError(err.message)), 30000);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, [load, restarting]);

  useEffect(() => {
    if (!restarting) return undefined;
    const poll = setInterval(async () => {
      try {
        await load();
        setRestarting(false);
      } catch {
        // The service is still restarting.
      }
    }, 2000);
    return () => clearInterval(poll);
  }, [restarting, load]);

  const restart = async () => {
    if (!window.confirm('Restart the website now? It will be unavailable for a few seconds.')) return;
    try {
      const res = await fetch('/admin/api/system/restart', {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `Request failed (${res.status})`);
      setRestarting(true);
    } catch (err) {
      setError(err.message);
    }
  };

  if (error && !info) {
    return (
      <div className="w-full p-8">
        <div className="rounded border border-red-500/40 bg-red-900/20 px-4 py-3 text-red-200">{error}</div>
      </div>
    );
  }

  if (!info) return <div className="w-full p-8 text-gray-300">{__dlnsSiteText("frontend_pages.SystemAdmin_Loading_system_information")}</div>;

  const commits = info.git?.history || [];

  return (
    <div className="w-full max-w-6xl space-y-6 p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_System_Status")}</h1>
          <p className="mt-2 text-gray-300">{__dlnsSiteText("frontend_pages.SystemAdmin_Live_process_health_deployment_version_recent_re")}</p>
          <p className="mt-1 text-xs text-gray-500">
            {lastUpdated ? __dlnsSiteText("frontend_pages.SystemAdmin_Last_updated_value1", { value1: `${formatDate(lastUpdated)}` }) : __dlnsSiteText("frontend_pages.SystemAdmin_Waiting_for_system_information")}
            {' · '}{__dlnsSiteText("frontend_pages.SystemAdmin_refreshes_every_30_seconds")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => load().catch((err) => setError(err.message))}
            disabled={refreshing || restarting}
            className="rounded border border-gray-600 px-3 py-2 text-sm font-semibold text-gray-200 hover:border-blue-400/70 disabled:opacity-50"
          >
            {refreshing ? __dlnsSiteText("frontend_pages.SystemAdmin_Refreshing") : __dlnsSiteText("frontend_pages.SystemAdmin_Refresh_now")}
          </button>
          <a
            href="/react-admin"
            className="inline-flex items-center rounded border border-gray-600 px-3 py-2 text-sm font-semibold text-gray-200 hover:border-blue-400/70"
          >{__dlnsSiteText("frontend_pages.SystemAdmin_Back_to_Admin")}</a>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-500/40 bg-red-900/20 px-4 py-3 text-red-200">{error}</div>
      )}

      {restarting && (
        <div className="rounded border border-yellow-500/40 bg-yellow-900/20 px-4 py-3 text-yellow-200">{__dlnsSiteText("frontend_pages.SystemAdmin_Restart_requested_This_page_will_reconnect_autom")}</div>
      )}

      <section className="space-y-3" aria-labelledby="health-heading">
        <div>
          <h2 id="health-heading" className="text-xl font-semibold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_Process_health")}</h2>
          <p className="mt-1 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Values_describe_the_current_web_server_process_u")}</p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Uptime")} value={formatDuration(info.uptime_s + offsetS)} description={__dlnsSiteText("frontend_pages.SystemAdmin_Time_since_this_process_started")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Last_restart")} value={formatDate(info.started_at * 1000)} description={__dlnsSiteText("frontend_pages.SystemAdmin_Time_when_the_process_started_shown_in_your_brow")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Process_ID")} value={info.pid} description={__dlnsSiteText("frontend_pages.SystemAdmin_Operating_system_process_identifier")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Python")} value={info.python} description={__dlnsSiteText("frontend_pages.SystemAdmin_Runtime_version_used_by_the_server")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Active_threads")} value={info.threads} description={__dlnsSiteText("frontend_pages.SystemAdmin_Threads_currently_active_in_this_process")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Platform")} value={info.platform} description={__dlnsSiteText("frontend_pages.SystemAdmin_Operating_system_and_runtime_platform")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Database_size")} value={formatBytes(info.db_size_bytes)} description={__dlnsSiteText("frontend_pages.SystemAdmin_Current_size_of_the_configured_SQLite_database_f")} />
          <Stat label={__dlnsSiteText("frontend_pages.SystemAdmin_Restart_mode")} value={info.restart_mode} description={__dlnsSiteText("frontend_pages.SystemAdmin_Configured_service_or_process_restart_mechanism")} />
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="deployment-heading">
        <div>
          <h2 id="deployment-heading" className="text-xl font-semibold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_Deployment_and_repository")}</h2>
          <p className="mt-1 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Running_commit_is_checked_out_locally_Latest_Git")}{info.git?.repository_url && (
              <>{__dlnsSiteText("frontend_pages.SystemAdmin_Repository")}<a className="text-blue-400 hover:underline" href={info.git.repository_url} target="_blank" rel="noopener noreferrer">{info.git.repository_url}</a>.</>
            )}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Stat
            label={__dlnsSiteText("frontend_pages.SystemAdmin_Running_commit")}
            value={formatCommit(info.git?.local)}
            description={`${info.git?.local?.author || 'Author unavailable'} · ${formatDate(info.git?.local?.date)}`}
          />
          <Stat
            label={`Latest GitHub commit (${info.git?.branch || 'main'})${info.git?.up_to_date === false ? ' — update available' : ''}`}
            value={formatCommit(info.git?.remote)}
            description={`${info.git?.remote?.author || 'Author unavailable'} · ${formatDate(info.git?.remote?.date)}`}
          />
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="files-heading">
        <div>
          <h2 id="files-heading" className="text-xl font-semibold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_Important_file_sizes")}</h2>
          <p className="mt-1 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Tracked_source_and_project_files_plus_the_active")}</p>
        </div>
        <div className="overflow-hidden rounded-xl border border-gray-700/60">
          {(info.file_sizes || []).map((file) => (
            <div key={file.path} className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-700/60 px-4 py-3 last:border-b-0">
              <code className="text-sm text-gray-200">{file.path}</code>
              <span className="text-sm font-semibold text-white">{formatBytes(file.size_bytes)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="history-heading">
        <div>
          <h2 id="history-heading" className="text-xl font-semibold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_Recent_commit_history")}</h2>
          <p className="mt-1 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Most_recent_commits_available_in_this_checkout_i")}</p>
        </div>
        <div className="overflow-hidden rounded-xl border border-gray-700/60">
          {commits.length ? commits.map((commit) => (
            <div key={commit.sha} className="border-b border-gray-700/60 px-4 py-3 last:border-b-0">
              <div className="break-words text-sm font-medium text-white">{formatCommit(commit)}</div>
              <div className="mt-1 text-xs text-gray-400">{commit.author || __dlnsSiteText("frontend_pages.SystemAdmin_Author_unavailable")} · {formatDate(commit.date)}</div>
            </div>
          )) : <p className="px-4 py-3 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Commit_history_is_unavailable")}</p>}
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="admin-links-heading">
        <div>
          <h2 id="admin-links-heading" className="text-xl font-semibold text-white">{__dlnsSiteText("frontend_pages.SystemAdmin_Admin_tools")}</h2>
          <p className="mt-1 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Quick_links_to_the_other_admin_pages_Access_depe")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {adminLinks.map((link) => (
            <a key={link.href} href={link.href} className="rounded border border-gray-700 px-3 py-2 text-sm text-gray-200 hover:border-blue-400/70 hover:text-white">
              {link.label}
            </a>
          ))}
        </div>
      </section>

      <div className="border-t border-gray-700/60 pt-5">
        <p className="mb-3 text-sm text-gray-400">{__dlnsSiteText("frontend_pages.SystemAdmin_Restarting_interrupts_active_requests_Use_this_o")}</p>
        <button
          type="button"
          onClick={restart}
          disabled={restarting}
          className="rounded bg-red-600 px-5 py-2.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
        >
          {restarting ? __dlnsSiteText("frontend_pages.SystemAdmin_Restarting") : __dlnsSiteText("frontend_pages.SystemAdmin_Restart_website")}
        </button>
      </div>
    </div>
  );
}
