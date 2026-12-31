"""Tests with invented data. Run:  python -m unittest discover tests"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))  # find the code
from privacy_mask import mask, unmask  # noqa: E402


class PrivacyMaskTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.table = Path(folder.name) / "table.json"

    def check(self, text, *hidden):
        masked = mask(text, self.table)
        for value in hidden:
            self.assertNotIn(value, masked)
        self.assertEqual(unmask(masked, self.table), text)
        return masked

    def test_fixed_formats(self):
        self.check("Email ana.teste@example.com, tel (11) 98765-4321, CPF 123.456.789-09",
                   "example.com", "98765", "456")
        self.check("CEP 01234-567, paguei R$ 1.250,00 ou 300 reais", "01234", "1.250", "300")
        self.check("Veja https://example.com/x?id=1 e @fulano.teste", "example", "fulano")
        self.check("Cartão 4111 1111 1111 1111", "1111")

    def test_names_and_places(self):
        masked = self.check("Reunião com Maria da Silva em São Paulo", "Maria", "Silva", "Paulo")
        self.assertEqual(masked, "Reunião com [NAME_1] em [PLACE_1]")
        self.check("ligar para o joão amanhã", "joão")
        self.check("Falar com Tkzorb sobre o projeto", "Tkzorb")
        self.check("Moro na Rua das Flores, 123", "Flores", "123")

    def test_same_value_same_code(self):
        self.assertEqual(mask("Falei com Zorblat", self.table), "Falei com [NAME_1]")
        self.assertEqual(mask("o zorblat respondeu", self.table), "o [NAME_1] respondeu")

    def test_normal_text_is_not_changed(self):
        for text in ("Estudar Python amanhã de manhã", "Me dê um briefing da semana 2026-12-27",
                     "What did I finish today?", "Treinar Muay Thai às 19:30", "vai para o treino",
                     "Criar Plano de Execução", "Ideias Para Animação", "Edit Good Videos"):
            self.assertEqual(mask(text, self.table), text)

    def test_secrets_are_never_saved(self):
        masked = mask("minha senha é Abacaxi99 e a chave nvapi-abcdefgh12345678", self.table)
        self.assertEqual(masked, "minha senha é [SECRET] e a chave [SECRET]")
        self.assertNotIn("Abacaxi", self.table.read_text("utf-8"))
        self.assertNotIn("nvapi", self.table.read_text("utf-8"))

    def test_user_lists(self):
        self.table.write_text(json.dumps(
            {"always_mask": ["projeto azul"], "never_mask": ["Zorblat"]}), "utf-8")
        self.assertEqual(mask("O Projeto Azul com Zorblat", self.table), "O [TERM_1] com Zorblat")

    def test_unmask_details(self):
        for i in range(10):
            mask(f"email a{i}@example.com", self.table)
        self.assertEqual(unmask("EMAIL_10 e [EMAIL_1] e [EMAIL_99]", self.table),
                         "a9@example.com e a0@example.com e [EMAIL_99]")

    def test_overlap_keeps_the_rest_hidden(self):
        self.table.write_text(json.dumps({"always_mask": ["Maria"]}), "utf-8")
        self.check("Falei com Maria Zorblat", "Maria", "Zorblat")

    def test_damaged_table_is_not_replaced(self):
        self.table.write_text("{broken", "utf-8")
        with self.assertRaises(ValueError):
            mask("Oi Maria", self.table)
        self.assertEqual(self.table.read_text("utf-8"), "{broken")


if __name__ == "__main__":
    unittest.main()
