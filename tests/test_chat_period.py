"""Which days or weeks a question is about. Run:  python -m unittest discover tests"""
import sys
import unittest
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))  # find the code
import chat  # noqa: E402
from chat_period import find_period  # noqa: E402
from privacy_mask import mask  # noqa: E402

TODAY = date(2026, 12, 23)  # a Wednesday, week 52 (Monday is the 21st)


def period(text):
    days, weeks = find_period(text, TODAY)
    return " ".join([d.strftime("%m-%d") for d in days] + ["w" + w.strftime("%m-%d") for w in weeks])


class PeriodTest(unittest.TestCase):
    def test_periods(self):
        for text, expected in {
            "Give me a briefing of today": "12-23", "Me faça um briefing de hoje": "12-23",
            "O que fiz ontem?": "12-22", "and the day before yesterday": "12-21", "anteontem": "12-21",
            "plan for tomorrow": "12-24", "tarefas de amanhã": "12-24", "depois de amanhã": "12-25",
            "What did I do on Monday?": "12-21", "o que tenho na sexta-feira": "12-25", "last Friday": "12-18",
            "sexta passada": "12-18", "next Monday": "12-28", "segunda que vem": "12-28",
            "last week": "w12-14", "resumo da semana passada": "w12-14", "última semana": "w12-14",
            "my week": "w12-21", "essa semana": "w12-21", "semana que vem": "w12-28", "2 weeks ago": "w12-07",
            "há duas semanas": "w12-07", "week 2026-W50": "w12-07", "week of December 14": "w12-14",
            "semana do dia 14": "w12-14", "tasks of 2026-12-05": "12-05", "dia 24/12": "12-24",
            "December 5th": "12-05", "5 de dezembro": "12-05", "dia 18": "12-18", "on the 18th": "12-18",
            "fim de semana": "12-26 12-27", "last weekend": "12-19 12-20", "last 3 days": "12-21 12-22 12-23",
            "from Monday to Wednesday": "12-21 12-22 12-23", "de segunda a quarta": "12-21 12-22 12-23",
            "since Monday": "12-21 12-22 12-23", "até sexta": "12-23 12-24 12-25",
            "today and this week": "12-23 w12-21", "compare ontem e hoje": "12-22 12-23",
        }.items():
            with self.subTest(text):
                self.assertEqual(period(text), expected)

    def test_no_period(self):
        for text in ("What should I do first?", "a segunda tarefa", "I finished 3/5 topics", "may I ask you?",
                     "resumo do mês", "this month until today", "the next weeks", "", "30/02", "last 90 days",
                     "since 2026-01-05"):
            with self.subTest(text):
                self.assertEqual(period(text), "")


class ContextTest(unittest.TestCase):
    NOW = datetime(2026, 12, 23, 10, 0)
    DATA = {
        "objectives": [{"title": "Learn chess"}], "brainstorms": [{"title": "New video"}],
        "weeks": {
            "2026-W50": {"tasks": [{"id": "o", "title": "Old task"}, {"id": "p", "title": "Hidden thing", "private": True}]},
            "2026-W52": {"tasks": [
                {"id": "a", "title": "Alpha", "notes": "alpha note", "subtopics": [
                    {"text": "daily step", "repeat": {"days": [0, 1, 2, 3, 4, 5, 6]}, "doneOn": "2026-12-23"}]},
                {"id": "b", "title": "Beta"}, {"id": "c", "title": "Gamma", "completedAt": "2026-12-22T09:00:00"}]}},
        "days": {"2026-12-23": {"items": [{"taskId": "a", "periods": ["night"]}]},
                 "2026-12-21": {"items": [{"taskId": "a", "periods": ["night"], "done": True}]},
                 "2026-12-07": {"items": [{"taskId": "p", "periods": ["night"]}, {"taskId": "o", "periods": ["night"]}]}}}

    def check(self, question, kept, gone):
        text = chat.build_context(self.DATA, self.NOW, question=question)
        for word in kept:
            self.assertIn(word, text, question)
        for word in gone:
            self.assertNotIn(word, text, question)
        return text

    def test_only_the_day(self):
        self.check("briefing of today", ["Alpha", "alpha note", "daily step [done]"], ["Beta", "Gamma", "Learn chess", "Last week"])
        self.check("yesterday", ["nothing was planned", "Gamma"], ["Alpha", "Beta"])
        self.check("on Monday", ["Alpha (night) [done]", "daily step [not recorded for this day]"], ["Beta"])
        self.check("tomorrow", ["nothing planned yet", "Alpha", "Beta"], ["Learn chess"])  # helps to plan
        self.check("next Monday", ["nothing planned yet", "no tasks", "Alpha", "Beta"], ["Learn chess"])  # empty week

    def test_weeks_and_lists(self):
        self.check("this week", ["Alpha", "Beta", "Gamma"], ["Last week", "Learn chess"])
        self.check("today and my objectives", ["Alpha", "Learn chess"], ["Beta", "New video"])
        self.check("what first?", ["Alpha", "Beta", "Learn chess", "New video", "Last week"], ["Old task"])

    def test_old_periods_keep_the_privacy_rules(self):
        for question in ("week 2026-W50", "2026-12-07"):
            self.check(question, ["Old task"], ["Hidden thing", "Alpha"])

    def test_labels_are_not_masked(self):
        text = "\n".join(self.check(q, [], []) for q in ("yesterday and next Friday", "on Monday", "next week", "2026-W50"))
        self.assertEqual(mask(text, Path("not-used.json"), save=False), text)


if __name__ == "__main__":
    unittest.main()
