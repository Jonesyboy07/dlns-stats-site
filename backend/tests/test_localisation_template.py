import json
import unittest
from pathlib import Path
from types import SimpleNamespace

from jinja2 import Environment, FileSystemLoader, select_autoescape


ROOT = Path(__file__).resolve().parents[2]


class LocalisationTemplateTests(unittest.TestCase):
    def test_base_template_uses_and_escapes_catalog_text(self):
        text = {
            path.stem: json.loads(path.read_text(encoding="utf-8"))
            for path in (ROOT / "localisation" / "en").glob("*.json")
        }
        text["navigation"]["community"] = "Custom <community>"
        env = Environment(
            loader=FileSystemLoader(ROOT / "templates"),
            autoescape=select_autoescape(["html"]),
        )
        html = env.get_template("base.html").render(
            site_text=text,
            request=SimpleNamespace(path="/"),
            url_for=lambda endpoint, **kwargs: "/" + endpoint,
            stylesheet_url=lambda path: "/" + path,
            cdn_image=lambda path: "/" + path,
        )
        self.assertEqual(html.count("Custom &lt;community&gt;"), 3)
        self.assertNotIn("Custom <community>", html)


if __name__ == "__main__":
    unittest.main()
