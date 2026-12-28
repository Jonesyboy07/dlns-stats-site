from flask import Blueprint, redirect, render_template

react_stats_bp = Blueprint('react_stats', __name__)


@react_stats_bp.get('/')
@react_stats_bp.get('/home')
def react_home():
    """Serve the React landing / home page."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/matchlist')
def matchlist():
    """Serve the React match list page."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/match/<int:match_id>')
def match_detail(match_id):
    """Serve the React match detail page."""
    return render_template('react.html', page='match_detail')


@react_stats_bp.get('/series/<int:match_id>')
def series_detail(match_id):
    """The series page was retired: send old links to the match page, whose
    "View Full Series" link opens the series on its week page."""
    return redirect(f'/matches/{match_id}', code=301)


@react_stats_bp.get('/players')
def players_list():
    """Serve the React players list page."""
    return render_template('react.html', page='players')


@react_stats_bp.get('/player/<int:account_id>')
def player_detail(account_id):
    """Serve the React player detail page."""
    return render_template('react.html', page='player_detail')


@react_stats_bp.get('/player/<int:account_id>/hero/<int:hero_id>')
def player_hero_detail(account_id, hero_id):
    """Serve the React Player × Hero page.

    Must be its own route: `/player/<account_id>` does not match a longer path, so
    without this a shared or reloaded Player × Hero URL 404s even though in-app
    navigation to it works.
    """
    return render_template('react.html', page='player_detail')


@react_stats_bp.get('/heroes')
def heroes_list():
    """Serve the React heroes list page."""
    return render_template('react.html', page='heroes')


@react_stats_bp.get('/hero/<int:hero_id>')
def hero_detail(hero_id):
    """Serve the React hero detail page."""
    return render_template('react.html', page='hero_detail')


@react_stats_bp.get('/items')
def items_page():
    """Serve the React items page."""
    return render_template('react.html', page='items')


@react_stats_bp.get('/item/<int:item_id>')
def item_detail(item_id):
    """Serve the React item page (same bundle as /items; the router picks the page)."""
    return render_template('react.html', page='items')


@react_stats_bp.get('/teams')
def teams_list():
    """Serve the React teams list page."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/team/<path:team_name>')
def team_detail(team_name):
    """Serve the React team detail page."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/overlays')
def overlay_studio():
    """Serve the public overlay builder."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/overlay')
@react_stats_bp.get('/overlay/<token>')
@react_stats_bp.get('/o')
@react_stats_bp.get('/o/<token>')
def overlay_display(token=None):
    """Serve only the transparent overlay graphic, without site navigation."""
    if token:
        from .overlays import public_display_status

        status = public_display_status(token)
        if status:
            return render_template('react.html', page='overlay'), status
    return render_template('react.html', page='overlay')


@react_stats_bp.get('/week')
def week_index():
    """Serve the merged Night Shift week page, which opens the newest week."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/week/<int:week>')
def week_detail(week):
    """Serve the merged Night Shift week page for one week."""
    return render_template('react.html', page='matchlist')


@react_stats_bp.get('/react-admin')
def react_admin_hub():
    """Serve the React Admin Hub page."""
    return render_template('react.html', page='match_admin')


@react_stats_bp.get('/react-admin/help-config')
def react_help_config_admin():
    """Serve the React help config editor page."""
    return render_template('react.html', page='site_banner_admin')


@react_stats_bp.get('/react-admin/site-banner')
def react_site_banner_admin():
    """Compatibility alias for the React help config editor page."""
    return render_template('react.html', page='site_banner_admin')


@react_stats_bp.get('/community')
def community_page():
    """Serve the React Community page."""
    return render_template('react.html', page='matchlist')
