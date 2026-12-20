import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useEffect, useState } from 'react';

const adminCards = [
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Flask_Admin_Panel"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Open_the_classic_admin_dashboard_for_server_level"),
    href: '/admin/',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Bulk_Match_Submit"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Ingest_a_full_week_with_multiple_sets_and_matches"),
    href: '/admin/matches',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Brackets"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Create_an_event_from_a_format_then_add_match_IDs_"),
    href: '/admin/brackets/',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Submitted_Brackets"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Read_only_view_of_each_event_bracket_scores_DQs_a"),
    href: '/admin/brackets/view',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Help_Config_Editor"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Edit_the_modular_help_page_content_and_the_shared"),
    href: '/react-admin/help-config',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_Analytics"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Privacy_friendly_site_traffic_views_visitors_top_"),
    href: '/admin/analytics',
  },
  {
    title: __dlnsSiteText("frontend_pages.ReactAdmin_System_Status"),
    description: __dlnsSiteText("frontend_pages.ReactAdmin_Uptime_last_restart_and_a_restart_button_Owner_an"),
    href: '/admin/system',
  },
];

export default function ReactAdmin() {
  const [loading, setLoading] = useState(true);
  const [access, setAccess] = useState({ logged_in: false, is_admin: false, user: null });
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    const loadAccess = async () => {
      try {
        setLoading(true);
        setError('');

        const res = await fetch('/admin/api/access', { credentials: 'include' });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to load access info');

        if (!cancelled) {
          setAccess({
            logged_in: Boolean(data.logged_in),
            is_admin: Boolean(data.is_admin),
            is_owner: Boolean(data.is_owner),
            user: data.user || null,
          });
        }
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Failed to load access info');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadAccess();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <div className="w-full p-8 text-gray-300">{__dlnsSiteText("frontend_pages.ReactAdmin_Loading_admin_tools")}</div>;
  }

  if (error) {
    return (
      <div className="w-full p-8">
        <div className="rounded border border-red-500/40 bg-red-900/20 px-4 py-3 text-red-200">{error}</div>
      </div>
    );
  }

  if (!access.logged_in) {
    return (
      <div className="w-full p-8 max-w-3xl">
        <h1 className="text-3xl font-bold text-white mb-3">{__dlnsSiteText("frontend_pages.ReactAdmin_React_Admin_Hub")}</h1>
        <p className="text-gray-300 mb-6">{__dlnsSiteText("frontend_pages.ReactAdmin_Sign_in_first_to_access_admin_tools")}</p>
        <a
          href="/auth/login"
          className="inline-flex items-center rounded bg-blue-600 px-4 py-2 text-white font-semibold hover:bg-blue-500"
        >{__dlnsSiteText("frontend_pages.ReactAdmin_Login_with_Discord")}</a>
      </div>
    );
  }

  if (!access.is_admin && !access.is_owner) {
    return (
      <div className="w-full p-8 max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h1 className="text-3xl font-bold text-white">{__dlnsSiteText("frontend_pages.ReactAdmin_React_Admin_Hub_2")}</h1>
          <a
            href="/auth/logout"
            className="inline-flex items-center rounded border border-gray-600 px-3 py-2 text-sm font-semibold text-gray-200 hover:border-red-400/70 hover:text-red-200"
          >{__dlnsSiteText("frontend_pages.ReactAdmin_Logout")}</a>
        </div>
        <p className="text-gray-300">{__dlnsSiteText("frontend_pages.ReactAdmin_You_are_logged_in_as")}<span className="text-white font-semibold">{access.user?.username || __dlnsSiteText("frontend_pages.ReactAdmin_Unknown_user")}</span>{__dlnsSiteText("frontend_pages.ReactAdmin_but_this_account_does_not_have_admin_privileges")}</p>
      </div>
    );
  }

  return (
    <div className="w-full p-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-white">{__dlnsSiteText("frontend_pages.ReactAdmin_React_Admin_Hub_3")}</h1>
          <p className="text-gray-300 mt-2">{__dlnsSiteText("frontend_pages.ReactAdmin_Quick_access_to_admin_tools_used_across_React_bac")}</p>
        </div>
        <a
          href="/auth/logout"
          className="inline-flex items-center rounded border border-gray-600 px-3 py-2 text-sm font-semibold text-gray-200 hover:border-red-400/70 hover:text-red-200"
        >{__dlnsSiteText("frontend_pages.ReactAdmin_Logout_2")}</a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[...(access.is_admin ? adminCards : adminCards.filter((card) => card.href === '/admin/system')), ...(access.is_owner ? [{
          title: __dlnsSiteText("frontend_pages.ReactAdmin_CDN_Uploads"),
          description: __dlnsSiteText("frontend_pages.ReactAdmin_Upload_and_replace_public_CDN_files_Owner_and_co_"),
          href: '/admin/cdn/',
        }] : [])].map((card) => (
          <a
            key={card.href}
            href={card.href}
            className="block rounded-xl border border-gray-700/60 bg-gray-800/30 p-5 hover:border-blue-500/50 hover:bg-gray-800/50 transition"
          >
            <h2 className="text-lg font-semibold text-white mb-2">{card.title}</h2>
            <p className="text-sm text-gray-300">{card.description}</p>
          </a>
        ))}
      </div>
    </div>
  );
}
