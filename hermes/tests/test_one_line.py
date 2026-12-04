import unittest

from onepm.one_line import flat_line, one_line


class OneLineTest(unittest.TestCase):
    def test_breaks_of_any_kind_become_spaces(self):
        self.assertEqual(flat_line("a\nb\r\nc\u0085d e f\tg"), "a b c d e f g")

    def test_invisible_format_characters_go(self):
        self.assertEqual(flat_line("ab‮c​d﻿"), "abcd")

    def test_spaces_collapse_and_ends_are_trimmed(self):
        self.assertEqual(flat_line("  a    b  "), "a b")

    def test_none_is_empty(self):
        self.assertEqual(flat_line(None), "")
        self.assertEqual(one_line(None), "")

    def test_flat_line_keeps_any_length_and_one_line_cuts_at_80(self):
        self.assertEqual(flat_line("y" * 200), "y" * 200)
        self.assertEqual(one_line("y" * 200), "y" * 80 + "…")
        self.assertEqual(one_line("y" * 80), "y" * 80)
        self.assertEqual(one_line("a\nb"), "a b")


if __name__ == "__main__":
    unittest.main()
