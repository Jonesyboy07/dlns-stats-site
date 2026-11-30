import os

# Saving games through the admin panel starts demo parsing in the background, which
# downloads replays. Tests that exercise a submission must never do that; the tests of
# the hook itself turn it back on and replace the parser.
os.environ.setdefault("DEMO_PARSE_ON_SUBMIT", "false")
