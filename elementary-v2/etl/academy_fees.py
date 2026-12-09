"""Read an academy's education-office fee disclosure (NEIS PSNBY_THCC_CNTNT).

NEIS publishes each 학원·교습소's registered tuition as one string,
'초등영어A(4주)(주2회, 회당105분):160000, 중등영어:250000', with no column for what
the amount covers. The registration form behind it has a 교습기간 (4주, 1개월, 8회,
분기 ...), but NEIS does not publish that field, so the period is only known when
the academy wrote it into the item name. What a 2026-12-09 sample of 20+ disclosures
showed (docs/research/academy-fees/FEE_DISCLOSURE_SAMPLE_20261209.md):

- Most item names carry no period ('초등영어A', '피아노(중급)', '미술1'). Those amounts
  are left out: a parent cannot tell a month from a quarter, so the number misleads.
- '주2회', '주3' and '회당150분' are frequency and lesson length, not the period.
- Some names do say it: '(4주)', '(4.2주)', '코딩 8주', '(8회)', '3개월', '1개월'.
  Only those items are published, with that period as their unit.
- Item names hold commas ('정보기술자격, 워드, 엑셀 등(초등부):140000',
  '(주1회, 회당215분)'), so the string is split on ':<amount>,' boundaries, not commas.
- 0원 items ('Standard A:0') and an item with no amount are disclosures in name
  only and are skipped. THCC_OTHBC_YN = 'N' marks a fee the office does not make
  public; nothing is published for it.
- LOAD_DTM is when the office's record was last loaded; it is the 기준일 shown.
  A disclosure whose 기준일 is more than two years before the run date is dropped
  (대표 결정 2026-12-09); the screen applies the same cut on the day it is viewed
  (src/utils/feeDisclosure.ts), so a row that ages past it between runs is hidden too.

The result goes into the institution's entry in academy_address_serving.institutions
(build_academy_marker_snapshot.py), so no new table or SQL is needed.
"""

from __future__ import annotations

import re
from datetime import date

# 'name:amount' pairs. The name runs up to ':<digits>' followed by a comma or the end,
# so commas inside a name stay in it.
ITEM = re.compile(r"\s*(?P<name>.+?)\s*:\s*(?P<won>\d+)\s*(?:,|$)")

# A period written as a count of months: '3개월', '1개월', '한 달', '1달'.
MONTHS = re.compile(r"(?<![0-9.])(\d{1,2})\s*개월|(?<![0-9])(1)\s*달|(한)\s*달")
# A period in weeks: '4주', '4.2주', '코딩 8주'. '주2회' and '주3' put 주 before the
# number and are frequency, so the number must come first and must not be '주N'.
WEEKS = re.compile(r"(?<![0-9.주])(\d{1,2}(?:\.\d)?)\s*주(?!\s*[0-9])")
# A total of lessons: '(8회)', '12회'. Not '주2회' (frequency), '회당'/'회115분'
# (length) or '2회차'.
SESSIONS = re.compile(r"(?<![0-9주])(?<!주\s)(\d{1,3})\s*회(?![당차0-9])")

MIN_WON = 10_000
MAX_WON = 5_000_000
MAX_ITEMS = 8
MAX_AGE_YEARS = 2


def stale_before(today: date) -> str:
    """The oldest 기준일 still shown on `today`: the same day two years earlier (2월 29일은 28일)."""
    try:
        cutoff = today.replace(year=today.year - MAX_AGE_YEARS)
    except ValueError:
        cutoff = today.replace(year=today.year - MAX_AGE_YEARS, day=28)
    return cutoff.isoformat()


def parse_items(text: str) -> list[tuple[str, int]]:
    """Every 'name:amount' item, in order. Items without an amount are dropped."""
    items: list[tuple[str, int]] = []
    position = 0
    text = text or ""
    while position < len(text):
        match = ITEM.match(text, position)
        if not match:
            # A leftover with no ':<amount>' (a name the office cut off) ends the list.
            break
        items.append((match.group("name").strip(), int(match.group("won"))))
        position = match.end()
    return items


def item_period(name: str) -> str | None:
    """The period the item's name states ('1개월', '4주', '8회'), or None."""
    month = MONTHS.search(name)
    if month:
        count = month.group(1) or month.group(2) or "1"
        return f"{int(count)}개월"
    week = WEEKS.search(name)
    if week:
        value = week.group(1)
        return f"{value.rstrip('0').rstrip('.') if '.' in value else int(value)}주"
    session = SESSIONS.search(name)
    if session:
        return f"{int(session.group(1))}회"
    return None


def load_date(value: str) -> str | None:
    digits = re.sub(r"\D", "", value or "")
    if len(digits) != 8:
        return None
    return f"{digits[:4]}-{digits[4:6]}-{digits[6:]}"


def fee_disclosure(row: dict, today: date | None = None) -> dict | None:
    """The publishable part of one NEIS row's fee disclosure, or None.

    {"as_of": "2026-11-15", "items": [{"name", "won", "per"}], "hidden": 3}
    'hidden' counts the items left out because their period is not stated.
    None when the 기준일 is more than two years before `today` (default: the run date).
    """
    if str(row.get("THCC_OTHBC_YN") or "").strip().upper() == "N":
        return None
    items = [(name, won) for name, won in parse_items(str(row.get("PSNBY_THCC_CNTNT") or "")) if won > 0]
    if not items:
        return None
    shown: list[dict] = []
    seen: set[tuple[str, int]] = set()
    hidden = 0
    for name, won in items:
        period = item_period(name)
        if not period or not MIN_WON <= won <= MAX_WON:
            hidden += 1
            continue
        if (name, won) in seen:
            continue
        seen.add((name, won))
        shown.append({"name": name[:40], "won": won, "per": period})
    as_of = load_date(str(row.get("LOAD_DTM") or ""))
    if not shown or not as_of or as_of < stale_before(today or date.today()):
        return None
    return {"as_of": as_of, "items": shown[:MAX_ITEMS], "hidden": hidden + max(0, len(shown) - MAX_ITEMS)}
