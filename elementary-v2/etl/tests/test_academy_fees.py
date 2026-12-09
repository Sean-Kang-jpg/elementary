"""Education-office fee disclosures (etl/academy_fees.py).

Cases come from the 2026-12-09 NEIS sample
(docs/research/academy-fees/FEE_DISCLOSURE_SAMPLE_20261209.md).
"""

import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from academy_fees import fee_disclosure, item_period, parse_items, stale_before  # noqa: E402
from build_academy_marker_snapshot import institution_list  # noqa: E402


class ParseItemsTest(unittest.TestCase):
    def test_plain_list(self):
        self.assertEqual(parse_items("초등영어:251550, 중등영어:273480"), [("초등영어", 251550), ("중등영어", 273480)])

    def test_commas_inside_names(self):
        text = "초등주1회(4.2주)(주1회, 회당215분):170000, 정보기술자격, 워드, 엑셀 등(초등부):140000"
        self.assertEqual(parse_items(text), [("초등주1회(4.2주)(주1회, 회당215분)", 170000), ("정보기술자격, 워드, 엑셀 등(초등부)", 140000)])

    def test_trailing_name_without_amount(self):
        self.assertEqual(parse_items("코딩A:90000, 사무자동화-OA(대학부 및 성인)"), [("코딩A", 90000)])

    def test_blank(self):
        self.assertEqual(parse_items(" "), [])


class ItemPeriodTest(unittest.TestCase):
    def test_stated_periods(self):
        self.assertEqual(item_period("초등영어A(4주)(주1회,회당105분)"), "4주")
        self.assertEqual(item_period("초등영어A(4.2주)(주2회, 회당150분)"), "4.2주")
        self.assertEqual(item_period("코딩 12주"), "12주")
        self.assertEqual(item_period("초등특강2주A"), "2주")
        self.assertEqual(item_period("영어초등(8회)"), "8회")
        self.assertEqual(item_period("수학(3개월)"), "3개월")
        self.assertEqual(item_period("1개월 과정"), "1개월")

    def test_frequency_and_length_are_not_periods(self):
        for name in ("주2회반", "바이엘(주3회)", "실용영어회화(주3,회당60분)", "초등영어(주3회,회115분)",
                     "영어(26-주3A)", "영어(방학-주2B)", "초등영어A", "피아노(중급)", "미술1", "주 2회", "2회차"):
            self.assertIsNone(item_period(name), name)


class FeeDisclosureTest(unittest.TestCase):
    def row(self, text, **extra):
        return {"PSNBY_THCC_CNTNT": text, "THCC_OTHBC_YN": "Y", "LOAD_DTM": "20261122", **extra}

    def test_two_year_cut(self):
        today = date(2026, 12, 9)
        self.assertEqual(stale_before(today), "2024-12-09")
        self.assertIsNotNone(fee_disclosure(self.row("코딩 4주:112000", LOAD_DTM="20241209"), today))
        self.assertIsNone(fee_disclosure(self.row("코딩 4주:112000", LOAD_DTM="20241208"), today))
        self.assertIsNone(fee_disclosure(self.row("코딩 4주:112000", LOAD_DTM="20231018"), today))
        self.assertEqual(stale_before(date(2028, 2, 29)), "2026-02-28")

    def test_keeps_stated_period_items_only(self):
        result = fee_disclosure(self.row("초등영어A(4주)(주1회,회당105분):80000, 초등영어(주3회,회115분):250000, 중등영어:300000"))
        self.assertEqual(result, {
            "as_of": "2026-11-22",
            "items": [{"name": "초등영어A(4주)(주1회,회당105분)", "won": 80000, "per": "4주"}],
            "hidden": 2,
        })

    def test_nothing_when_no_item_states_a_period(self):
        self.assertIsNone(fee_disclosure(self.row("초등A:190000, 초등B:240000")))

    def test_not_public(self):
        self.assertIsNone(fee_disclosure(self.row("코딩 4주:112000", THCC_OTHBC_YN="N")))

    def test_zero_and_implausible_amounts(self):
        self.assertIsNone(fee_disclosure(self.row("Standard A(4주):0, 특강(4주):7000")))

    def test_needs_a_load_date(self):
        self.assertIsNone(fee_disclosure(self.row("코딩 4주:112000", LOAD_DTM="")))

    def test_duplicates_and_cap(self):
        text = ", ".join(f"코딩 {weeks}주:{weeks * 28000}" for weeks in range(1, 12)) + ", 코딩 1주:28000"
        result = fee_disclosure(self.row(text))
        self.assertEqual(len(result["items"]), 8)
        self.assertEqual(result["hidden"], 3)


class MarkerInstitutionTest(unittest.TestCase):
    def test_marker_entry_carries_fees(self):
        rows = [{"ACA_NM": "가교습소", "ACA_INSTI_SC_NM": "교습소", "REALM_SC_NM": "정보",
                 "ATPT_OFCDC_SC_CODE": "J10", "ACA_ASNUM": "3000000001",
                 "LE_CRSE_LIST_NM": "코딩 4주", "PSNBY_THCC_CNTNT": "코딩 4주:112000, 코딩A:90000",
                 "THCC_OTHBC_YN": "Y", "LOAD_DTM": "20250413"}]
        [entry] = institution_list(rows, today=date(2026, 12, 9))
        self.assertEqual(entry["fees"], {"as_of": "2025-04-13", "items": [{"name": "코딩 4주", "won": 112000, "per": "4주"}], "hidden": 1})

    def test_marker_entry_without_fees(self):
        rows = [{"ACA_NM": "나학원", "ACA_INSTI_SC_NM": "학원", "REALM_SC_NM": "입시.검정 및 보습",
                 "ATPT_OFCDC_SC_CODE": "B10", "ACA_ASNUM": "1", "PSNBY_THCC_CNTNT": " ", "LOAD_DTM": "20261101"}]
        self.assertNotIn("fees", institution_list(rows)[0])


if __name__ == "__main__":
    unittest.main()
