import os
import tempfile
import unittest
from pathlib import Path

from backend.app.api_docs_content import get_api_docs_content
from backend.app.main_web import create_app


class ApiDocsTests(unittest.TestCase):
    def setUp(self):
        self._old_env = {
            key: os.environ.get(key)
            for key in ("DB_PATH", "CACHE_DIR", "CACHE_WARMUP_ON_STARTUP", "BASE_URL")
        }
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        os.environ["DB_PATH"] = str(Path(self.tmp.name) / "dlns.sqlite3")
        os.environ["CACHE_DIR"] = str(Path(self.tmp.name) / "cache")
        os.environ["CACHE_WARMUP_ON_STARTUP"] = "false"
        os.environ["BASE_URL"] = "https://example.test"

        self.app = create_app()
        self.app.config.update(TESTING=True)
        self.client = self.app.test_client()

    def tearDown(self):
        for key, value in self._old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def test_api_docs_renders_editable_copy_and_examples(self):
        content = get_api_docs_content()
        response = self.client.get("/api/docs")

        self.assertEqual(response.status_code, 200)
        html = response.get_data(as_text=True)
        self.assertIn(content["intro"], html)
        self.assertIn(content["getting_started"]["body"], html)
        self.assertIn(content["actions"]["show_docs"], html)
        self.assertIn(content["actions"]["hide_docs"], html)
        self.assertIn(content["quick_reference"]["endpoints"][0]["description"], html)
        self.assertIn('"match_id": 123456', html)
        self.assertIn("http://localhost/db/matches/latest/paged?page=1&amp;per_page=10", html)
        self.assertIn(content["usage_examples"]["examples"][2]["title"], html)


if __name__ == "__main__":
    unittest.main()
