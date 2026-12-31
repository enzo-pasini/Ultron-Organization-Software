"""Finds which days or weeks a question is about, in English or Portuguese.

"What did I do on Friday?" -> that Friday      "Resumo da semana passada" -> last week
No period found -> empty lists: the chat then sends its normal, complete summary.
It runs on this PC, with simple word rules. Nothing is sent anywhere.
"""
import re
from datetime import date, timedelta

from privacy_mask import fold

MAX_DAYS = 31          # a longer range uses the complete summary
NEAR = 60              # "24/12" without a year must be this close to today (so "3/5 done" is not a date)
DAY_NAMES = [r"monday|segunda", r"tuesday|terca", r"wednesday|quarta", r"thursday|quinta", r"friday|sexta",
             r"saturday|sabado", r"sunday|domingo"]
MONTHS = [r"jan(?:uary|eiro)?", r"feb(?:ruary)?|fev(?:ereiro)?", r"mar(?:ch|co)?", r"apr(?:il)?|abr(?:il)?",
          r"may|maio?", r"june?|junho?", r"july?|julho?", r"aug(?:ust)?|ago(?:sto)?", r"sep(?:t|tember)?|set(?:embro)?",
          r"oct(?:ober)?|out(?:ubro)?", r"nov(?:ember|embro)?", r"dec(?:ember)?|dez(?:embro)?"]
MONTH = "|".join(f"(?P<m{n}>{names})" for n, names in enumerate(MONTHS, 1))
LAST = r"(?:last|previous|past|ultim[oa]|passad[oa])"
NEXT = r"(?:next|proxim[oa]|que\s+vem)"
# In Portuguese "segunda" is Monday, but "segunda tarefa" is the second task.
NOT_ORDINAL = r"(?!\s+(?:tarefa|vez|parte|opcao|etapa|fase|semana|coisa|ideia|melhoria|questao|pergunta|aula))"


def make_date(year, month, day):
    try:
        return date(year, month, day)
    except ValueError:
        return None


def nearest(options, today):
    options = [d for d in options if d]
    return min(options, key=lambda d: abs((d - today).days)) if options else None


def find_period(text, today):
    """Returns (days, mondays of the weeks), both sorted."""
    text = " ".join(fold(text or "").split())
    if re.search(r"\b(months?|mes|meses|years?|anos?)\b", text):
        return [], []  # longer than this file understands
    days, weeks = set(), set()
    monday = today - timedelta(days=today.weekday())

    def take(pattern, action):
        """Use each match and remove it, so that the next rules do not read it again."""
        nonlocal text

        def use(match):
            return " | " if action(match) else match.group(0)
        text = re.sub(pattern, use, text)

    def add_day(day, whole_week=False):
        if day and whole_week:
            weeks.add(day - timedelta(days=day.weekday()))
        elif day:
            days.add(day)
        return bool(day)

    def add_week(shift):
        weeks.add(monday + timedelta(days=7 * shift))
        return True

    # Dates. "week of December 14" and "semana do dia 14" mean the whole week.
    week_of = r"(?P<w>\bweek\s+(?:of|from)\s+(?:the\s+)?|\bsemana\s+d[eoa]\s+)?(?:\bdia\s+)?"
    take(week_of + r"\b(\d{4})-(\d\d)-(\d\d)\b",
         lambda m: add_day(make_date(int(m[2]), int(m[3]), int(m[4])), m["w"]))

    def slash(m):
        if m[4]:
            year = int(m[4]) + (2000 if len(m[4]) == 2 else 0)
            return add_day(make_date(year, int(m[3]), int(m[2])), m["w"])
        day = nearest([make_date(today.year + n, int(m[3]), int(m[2])) for n in (-1, 0, 1)], today)
        return bool(day) and abs((day - today).days) <= NEAR and add_day(day, m["w"])
    take(week_of + r"\b(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d\d))?\b", slash)

    def named(m):
        month = next(n for n in range(1, 13) if m[f"m{n}"])
        years = [int(m["y"])] if m["y"] else [today.year + n for n in (-1, 0, 1)]
        return add_day(nearest([make_date(y, month, int(m["d"])) for y in years], today), m["w"])
    year = r"(?:,?\s+(?:de\s+|of\s+)?(?P<y>20\d\d))?\b"
    take(week_of + rf"\b(?P<d>\d{{1,2}})(?:st|nd|rd|th)?\s+(?:de\s+|of\s+)?(?:{MONTH})\b" + year, named)
    take(week_of + rf"\b(?:{MONTH})\s+(?:the\s+)?(?P<d>\d{{1,2}})(?:st|nd|rd|th)?\b" + year, named)

    def day_number(m):
        first = today.replace(day=1)
        months = [first - timedelta(days=1), first, first + timedelta(days=32)]
        number = int(m["a"] or m["b"])
        return add_day(nearest([make_date(d.year, d.month, number) for d in months], today), m["w"])
    take(r"(?P<w>\bweek\s+of\s+|\bsemana\s+do\s+)?(?:\b(?:dia|day)\s+(?P<a>\d{1,2})\b|\bthe\s+(?P<b>\d{1,2})(?:st|nd|rd|th)\b)",
         day_number)

    # "last 3 days", "2 weeks ago", weekends (before "semana", because of "fim de semana").
    def last_days(m):
        count = int(m[1])
        days.update(today - timedelta(days=n) for n in range(min(count, MAX_DAYS + 1)))
        return True
    take(r"\b(?:last|past|ultimos)\s+(\d{1,3})\s+(?:days|dias)\b", last_days)
    number = r"(\d{1,2}|two|duas|three|tres)"
    count = {"two": 2, "duas": 2, "three": 3, "tres": 3}
    take(rf"\b{number}\s+(?:weeks\s+ago|semanas\s+atras)\b|\bha\s+{number}\s+semanas\b",
         lambda m: add_week(-(count.get(m[1] or m[2]) or int(m[1] or m[2]))))

    def weekend(shift):
        days.update(monday + timedelta(days=7 * shift + n) for n in (5, 6))
        return True
    name = r"(?:weekend|(?:fim|final)\s+de\s+semana)"
    take(rf"\b{LAST}\s+{name}\b|\b{name}\s+passado\b", lambda m: weekend(-1))
    take(rf"\b{NEXT}\s+{name}\b|\b{name}\s+que\s+vem\b", lambda m: weekend(0 if today.weekday() < 5 else 1))
    take(rf"\b{name}\b", lambda m: weekend(0))

    # Weeks.
    if re.search(r"\b(weeks|semanas)\b", text):
        return [], []  # "the next weeks": not clear enough

    def week_number(m):
        try:
            weeks.add(date.fromisocalendar(int(m[1] or today.isocalendar()[0]), int(m[2]), 1))
        except ValueError:
            return False
        return True
    take(r"(?:\b(?:week|semana)\s+)?\b(?:(20\d\d)-)?w(\d\d)\b", week_number)
    take(rf"\b{LAST}\s+week\b|\bsemana\s+(?:passada|anterior)\b|\bultima\s+semana\b", lambda m: add_week(-1))
    take(rf"\b{NEXT}\s+week\b|\bsemana\s+que\s+vem\b|\bproxima\s+semana\b", lambda m: add_week(1))

    # Days of the week: this week, unless the question says last or next.
    for index, names in enumerate(DAY_NAMES):
        week_day = rf"\b(?:{names})(?:[\s-]feira)?s?\b{NOT_ORDINAL}"
        back = today - timedelta(days=(today.weekday() - index) % 7 or 7)
        ahead = today + timedelta(days=(index - today.weekday()) % 7 or 7)
        take(rf"\b{LAST}\s+{week_day}|{week_day}\s+passad[oa]\b", lambda m, d=back: add_day(d))
        take(rf"\b{NEXT}\s+{week_day}|{week_day}\s+que\s+vem\b", lambda m, d=ahead: add_day(d))
        take(week_day, lambda m, d=monday + timedelta(days=index): add_day(d))

    take(r"\b(?:week|semana)\b", lambda m: add_week(0))
    take(r"\b(?:day\s+before\s+yesterday|anteontem)\b", lambda m: add_day(today - timedelta(days=2)))
    take(r"\b(?:day\s+after\s+tomorrow|depois\s+de\s+amanha)\b", lambda m: add_day(today + timedelta(days=2)))
    take(r"\b(?:yesterday|ontem|last\s+night)\b", lambda m: add_day(today - timedelta(days=1)))
    take(r"\b(?:tomorrow|amanha)\b", lambda m: add_day(today + timedelta(days=1)))
    take(r"\b(?:today|tonight|hoje)\b", lambda m: add_day(today))

    # "from Monday to Friday", "since Tuesday", "until Friday": include the days between.
    if days:
        first, last = min(days), max(days)
        if re.search(r"\b(?:since|desde)\b", text):
            last = max(last, today)
        elif len(days) == 1 and re.search(r"\b(?:until|till|by|ate|before|antes)\b", text):
            first = min(first, today)
        elif not re.search(r"\b(?:from|between|until|till|through|entre|ate)\b|\|\s*(?:to|a)\s*\|", text):
            first = last = None
        if first:
            days = {first + timedelta(days=n) for n in range(min((last - first).days, MAX_DAYS) + 1)}
    if len(days) > MAX_DAYS:
        return [], []
    return sorted(days), sorted(weeks)
