"""Public notice times are advisory. Only the school session can decide eligibility."""

import re
from datetime import datetime, timedelta, timezone

_CHINA = timezone(timedelta(hours=8))
_ROUND = re.compile(r"第([一二三四五六七八九十]|\d{1,2})(?:轮|次|阶段)")
_DATE = re.compile(
    r"(?:(20\d{2})[年./-])?(\d{1,2})[月./-](\d{1,2})日?"
    r"(?:[（(](?:星期|周)[一二三四五六日天][)）])?(\d{1,2})[:：](\d{2})(?::\d{2})?"
)


def round_window(lines: list[str], now: datetime) -> dict:
    """Use explicit school timestamps only. Never infer a deadline from academic weeks."""
    windows = []
    for raw in lines:
        compact = re.sub(r"\s+", "", raw)
        labels = _ROUND.findall(compact)
        dates = list(_DATE.finditer(compact))
        if len(labels) != 1 or len(dates) != 2 or not dates[0][1]:
            continue
        label = labels[0]
        number = int(label) if label.isascii() else "一二三四五六七八九十".index(label) + 1
        if not number or not re.fullmatch(
            r"[—–\-~～至到]+", compact[dates[0].end() : dates[1].start()]
        ):
            continue
        try:
            start, end = (
                datetime(int(m[1] or dates[0][1]), *map(int, m.groups()[1:]), tzinfo=_CHINA)
                for m in dates
            )
        except ValueError:
            continue
        if start < end and (number, start, end) not in windows:
            windows.append((number, start, end))
    current = [item for item in windows if item[1] <= now < item[2]]
    upcoming = sorted((item for item in windows if item[1] > now), key=lambda item: item[1])
    if len(current) == 1:
        number, start, end = current[0]
        state = "open"
    elif not current and upcoming and (len(upcoming) == 1 or upcoming[0][1] != upcoming[1][1]):
        number, start, end = upcoming[0]
        state = "upcoming"
    else:
        return {"phase": "unknown", "round": None, "starts_at": None, "ends_at": None}
    return {
        "phase": state,
        "round": number,
        "starts_at": start.isoformat(),
        "ends_at": end.isoformat(),
    }
