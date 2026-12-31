"""Tests with invented data and a fake LLM on this PC. Run:  python -m unittest discover tests"""
import json
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))  # find the code
import chat  # noqa: E402

NOW = datetime(2026, 12, 23, 10, 0)  # a Wednesday
DATA = {
    "objectives": [{"title": "Learn chess", "areaId": "a"}], "areas": [{"id": "a", "name": "Health"}],
    "weeks": {"2026-W52": {"tasks": [
        {"id": "1", "title": "Ligar para Fernanda Zorblat", "notes": "tel 11 98765-4321", "subtopics": [
            {"text": "daily topic", "repeat": {"days": [3]}, "doneOn": "2026-12-23"},
            {"text": "sunday topic", "repeat": {"days": [0]}},
            {"text": "child topic", "level": 1, "done": False}]}]},
        "2026-W40": {"tasks": [{"id": "9", "title": "very old task"}]}},
    "days": {"2026-12-23": {"items": [{"taskId": "1", "periods": ["night"], "done": False}]}},
}


class FakeLLM(BaseHTTPRequestHandler):
    code, answer, seen, delay, raw = 200, "", None, 0, None

    def do_POST(self):
        FakeLLM.seen = {"path": self.path, "auth": self.headers["Authorization"],
                        "body": json.loads(self.rfile.read(int(self.headers["Content-Length"])))}
        time.sleep(FakeLLM.delay)
        self.send_response(FakeLLM.code)
        if FakeLLM.code == 302:
            self.send_header("Location", "/elsewhere")
        self.end_headers()
        body = FakeLLM.raw or json.dumps({"choices": [{"message": {"content": FakeLLM.answer}}]}).encode()
        try:
            self.wfile.write(body)
        except ConnectionError:
            pass  # the time-out test stops listening before the answer

    def log_message(self, *args):
        pass


class ChatTest(unittest.TestCase):
    def setUp(self):
        FakeLLM.code, FakeLLM.answer, FakeLLM.seen = 200, "ok", None
        FakeLLM.delay, FakeLLM.raw = 0, None
        server = HTTPServer(("127.0.0.1", 0), FakeLLM)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        (self.dir / "ultron.json").write_text(json.dumps(DATA), "utf-8")
        self.settings = {**chat.DEFAULTS, "LLM_API_KEY": "test-key", "ULTRON_CHAT_DATA": "real",
                         "LLM_BASE_URL": f"http://127.0.0.1:{server.server_port}/v1"}
        patch = mock.patch.object(chat, "settings", lambda: self.settings)
        patch.start()
        self.addCleanup(patch.stop)

    def ask(self, text="Me dê um briefing"):
        return chat.ask([{"role": "user", "content": text}], self.dir, NOW)

    def test_private_data_is_masked_and_restored(self):
        FakeLLM.answer = "<think>hmm</think>Ligue para [NAME_1]."
        before = (self.dir / "ultron.json").read_bytes()
        result = self.ask("O que falar com a Fernanda Zorblat?")
        sent = json.dumps(FakeLLM.seen["body"], ensure_ascii=False)
        for private in ("Fernanda", "Zorblat", "98765"):
            self.assertNotIn(private, sent)
        self.assertEqual(result["answer"], "Ligue para Fernanda Zorblat.")
        self.assertEqual(FakeLLM.seen["path"], "/v1/chat/completions")
        self.assertEqual(FakeLLM.seen["auth"], "Bearer test-key")
        self.assertEqual((self.dir / "ultron.json").read_bytes(), before)  # read-only

    def test_context(self):
        text = chat.build_context(DATA, NOW)
        self.assertIn("Now: Wednesday 2026-12-23, 10:00", text)
        self.assertIn("- daily topic [done]", text)
        self.assertIn("    - child topic [open]", text)
        self.assertNotIn("sunday topic", text)
        self.assertNotIn("very old task", text)

    def test_private_tasks_and_subjects_are_left_out(self):
        week = lambda *tasks: {"tasks": list(tasks)}
        data = {"weeks": {
            "2026-W51": week({"id": "a", "title": "secret plan"}, {"id": "b", "series": "s", "title": "old name"}),
            "2026-W52": week(
                {"id": "c", "title": "Secret Plan", "private": True}, {"id": "d", "series": "s", "title": "x", "private": True},
                {"id": "e", "title": "Criar conta na Zorbank", "notes": "zebra"},
                {"id": "f", "title": "Study", "description": "ajuda da minha mãe", "notes": "page 10", "subtopics": [
                    {"text": "Pagar a dívida"}, {"text": "Criar BANCO DE DADOS"}, {"text": "Campaign pain"}]})},
            "days": {"2026-12-23": {"items": [{"taskId": "c", "periods": ["night"]}]}},
            "brainstorms": [{"title": "Talk about my salary"}, {"title": "New video"}]}
        hidden = []
        text = chat.build_context(data, NOW, hidden)
        for gone in ("ecret", "old name", "Zorbank", "zebra", "mãe", "dívida", "salary"):
            self.assertNotIn(gone, text)
        for kept in ("- Study [open]", "page 10", "BANCO DE DADOS", "Campaign pain", "New video"):
            self.assertIn(kept, text)
        self.assertIn("Secret Plan (whole task)", hidden)
        self.assertIn("Pagar a dívida", hidden)

    def test_preview_sends_and_saves_nothing(self):
        result = chat.preview(self.dir, NOW)
        self.assertNotIn("Fernanda", result["text"])
        self.assertIsNone(FakeLLM.seen)
        self.assertFalse((self.dir / "privacy_table.json").exists())

    def test_empty_data(self):
        self.assertIn("nothing planned", chat.build_context({}, NOW))

    def test_demo_never_reads_real_data(self):
        self.settings["ULTRON_CHAT_DATA"] = "demo"
        result = self.ask()
        self.assertNotIn("Learn chess\n", result["context"])
        self.assertIn("- Build the weather app (morning) [open]", result["context"])
        self.assertIn("- Chess practice [open]", result["context"])  # done yesterday, open again today
        self.assertNotIn("Marina", result["context"])
        self.assertFalse((self.dir / "privacy_table.json").exists())

    def test_labels_are_not_masked(self):
        self.settings["ULTRON_CHAT_DATA"] = "demo"
        context = self.ask()["context"]
        for label in ("Now: Wednesday", "Today's sprint:", "This week (2026-W52):", "Last week (2026-W51):",
                      "where I stopped:", "Objectives:", "Improvements still open:", "Brainstorm cards"):
            self.assertIn(label, context)

    def test_errors_are_clear(self):
        for code, word in ((401, "API key"), (404, "model"), (429, "Wait"), (500, "500"), (302, "302")):
            FakeLLM.code = code
            with self.assertRaisesRegex(chat.ChatError, word):
                self.ask()
        FakeLLM.code, FakeLLM.answer = 200, ""
        with self.assertRaisesRegex(chat.ChatError, "empty"):
            self.ask()

    def test_each_failure_has_its_own_message(self):
        FakeLLM.raw = b"not json"
        with self.assertRaisesRegex(chat.ChatError, "could not read"):
            self.ask()
        FakeLLM.raw, FakeLLM.delay = None, 0.6
        with mock.patch.object(chat, "TIMEOUT", 0.2), self.assertRaisesRegex(chat.ChatError, "took more than"):
            self.ask()
        self.settings["LLM_BASE_URL"] = "http://127.0.0.1:9/v1"
        with self.assertRaisesRegex(chat.ChatError, "Could not reach"):
            self.ask()

    def test_thinking_that_uses_the_whole_limit(self):
        calls = []

        def fake(second):
            def send(messages, s, think=True):
                calls.append(think)
                if think:
                    return "", True
                if isinstance(second, Exception):
                    raise second
                return second, False
            return mock.patch.object(chat, "send_to_llm", send)
        with fake("Short answer"):
            answer = self.ask()["answer"]
        self.assertTrue(answer.startswith("Short answer") and answer.endswith(chat.QUICK_NOTE))
        self.assertEqual(calls, [True, False])
        for second in ("", chat.ChatError("error 400")):
            with fake(second), self.assertRaisesRegex(chat.ChatError, "used up its limit"):
                self.ask()

    def test_limit_and_thinking_option(self):
        for content in (None, "<think>not finished"):
            FakeLLM.raw = json.dumps({"choices": [{"finish_reason": "length", "message": {"content": content}}]}).encode()
            self.assertEqual(chat.send_to_llm([], self.settings), ("", True))
            self.assertNotIn("chat_template_kwargs", FakeLLM.seen["body"])
        chat.send_to_llm([], self.settings, think=False)
        self.assertEqual(FakeLLM.seen["body"]["chat_template_kwargs"], {"enable_thinking": False})

    def test_nothing_is_sent_without_key_or_with_damaged_table(self):
        (self.dir / "privacy_table.json").write_text("{broken", "utf-8")
        with self.assertRaisesRegex(chat.ChatError, "nothing was sent"):
            self.ask()
        self.settings["LLM_API_KEY"] = ""
        with self.assertRaisesRegex(chat.ChatError, "no API key"):
            self.ask()
        self.assertIsNone(FakeLLM.seen)

    def test_bad_messages(self):
        for bad in (None, [], ["x"], [{"role": "system", "content": "x"}], [{"role": "user", "content": " "}]):
            with self.assertRaises(chat.ChatError):
                chat.ask(bad, self.dir, NOW)

    def test_http_is_refused_for_other_sites(self):
        self.settings["LLM_BASE_URL"] = "http://example.com/v1"
        with self.assertRaisesRegex(chat.ChatError, "https"):
            self.ask()


class SettingsTest(unittest.TestCase):
    def test_env_file(self):
        with tempfile.TemporaryDirectory() as folder:
            env = Path(folder) / ".env"
            self.assertEqual(chat.settings(env)["ULTRON_CHAT_DATA"], "demo")
            env.write_text('# note\nLLM_API_KEY="abc=1"\nULTRON_CHAT_DATA=anything\nOTHER=x\n', "utf-8")
            s = chat.settings(env)
            self.assertEqual((s["LLM_API_KEY"], s["ULTRON_CHAT_DATA"]), ("abc=1", "demo"))
            self.assertNotIn("OTHER", s)


if __name__ == "__main__":
    unittest.main()
