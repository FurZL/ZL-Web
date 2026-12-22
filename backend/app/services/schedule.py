"""课表解析与对比服务。

内部统一为 CourseSlot；支持 ICS / ZJUT TXT 解析（PDF 占位），以及空闲时间对比。
解析任务应异步执行，本模块提供纯函数与规则，便于测试。
"""

from __future__ import annotations

import logging
import re
from dataclasses import asdict, dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

_BEIJING = ZoneInfo("Asia/Shanghai")


@dataclass
class CourseSlot:
    name: str
    location: str
    weekday: int  # 0=周一 … 6=周日
    lesson_start: int  # 开始节次（1-24）
    lesson_end: int  # 结束节次
    weeks: list[int]  # [1, 2, 3, ...]
    campus: str | None = None
    kind: str = "course"

    def to_dict(self) -> dict:
        return asdict(self)


# ZJUT 课表示例单元格：
# 课程名★ (3-5节)1-11周/校区:下沙校区/场地:2-N130/教师:xxx/...
_LESSON_RE = re.compile(r"\((\d+)-(\d+)节\)")
_WEEK_PUNCTUATION = str.maketrans("，、（）；～~—–至到", ",,();------")
_WEEK_RANGE = r"[0-9]+(?:[ \t]*-[ \t]*[0-9]+)?"
_WEEK_GROUP = re.compile(
    rf"(?P<numbers>{_WEEK_RANGE}(?:[ \t]*,[ \t]*{_WEEK_RANGE})*)[ \t]*"
    r"(?P<unit>周(?:[ \t]*(?:\((?P<paren>[单双])周?\)|(?P<after>[单双])周))?"
    r"|(?P<before>[单双])周|\((?P<before_paren>[单双])\)周)?"
)
_CAMPUS_RE = re.compile(r"校区[:：]([^/]+)")
_LOCATION_RE = re.compile(r"场地[:：]([^/]+)")


def parse_weeks(text: str, *, week_column: bool = False) -> list[int]:
    """按每个带“周”的区间分别应用单双周。独立周次列还可只写数字区间。"""
    normalized = text.strip().translate(_WEEK_PUNCTUATION)
    weeks: set[int] = set()
    cursor = 0
    for group in _WEEK_GROUP.finditer(normalized):
        if week_column:
            # 独立周次列不能只保留能识别的部分。整行留给用户在预览中核对。
            if not re.fullmatch(r"\s*[,;]?\s*第?\s*", normalized[cursor:group.start()]):
                return []
            cursor = group.end()
        elif not group["unit"]:
            continue
        parity = group["paren"] or group["after"] or group["before"] or group["before_paren"]
        for interval in group["numbers"].split(","):
            # 三位有效数字已经足以判定越界，避免转换超长整数。
            bounds = [int((part.strip().lstrip("0") or "0")[:3]) for part in interval.split("-")]
            if week_column and not 1 <= bounds[0] <= bounds[-1] <= 53:
                return []
            for week in range(max(1, bounds[0]), min(53, bounds[-1]) + 1):
                if not parity or week % 2 == (1 if parity == "单" else 0):
                    weeks.add(week)
    if week_column and normalized[cursor:].strip():
        return []
    return sorted(weeks)


def parse_zjut_cell(cell: str, weekday: int) -> list[CourseSlot]:
    """解析单个 ZJUT 课表单元格，可能含多门课程（以换行或分隔符分开）。"""
    slots: list[CourseSlot] = []
    for part in re.split(r"[\n;；]", cell):
        part = part.strip()
        if not part:
            continue
        name = re.split(r"★|\(", part)[0].strip()
        lesson = _LESSON_RE.search(part)
        weeks = parse_weeks(part)
        campus_m = _CAMPUS_RE.search(part)
        campus = campus_m.group(1).strip() if campus_m else None
        location_m = _LOCATION_RE.search(part)
        location = location_m.group(1).strip() if location_m else ""
        if not lesson or not weeks:
            continue
        slots.append(
            CourseSlot(
                name=name or "未命名课程",
                location=location or "",
                weekday=weekday,
                lesson_start=int(lesson.group(1)),
                lesson_end=int(lesson.group(2)),
                weeks=weeks,
                campus=campus,
            )
        )
    return slots


def _weeks_overlap(a: list[int], b: list[int]) -> bool:
    # 历史数据未记录周次时保守地视为每周占用，与前端网格一致。
    return not a or not b or bool(set(a) & set(b))


def compare(
    slots_a: list[CourseSlot], slots_b: list[CourseSlot], week: int | None = None
) -> dict:
    """对比两份课表。

    返回：
      same_classroom: 同教室同时间（考虑周次交集）
      both_free:      课程及日程均未占用的连续节次
      overlaps:       行课时段冲突（周次真正重叠才算）
    week 为空时计算全学期保守空闲；指定周时仅计算该周。空周次为历史未知周次，
    保守视为每周占用。个人日程不参与同教室判定，但参与忙闲和冲突计算。
    """
    if week is not None:
        slots_a = [s for s in slots_a if not s.weeks or week in s.weeks]
        slots_b = [s for s in slots_b if not s.weeks or week in s.weeks]

    same_classroom: list[dict] = []
    both_free: list[dict] = []
    overlaps: list[dict] = []

    for a in slots_a:
        for b in slots_b:
            if a.weekday != b.weekday:
                continue
            if not _weeks_overlap(a.weeks, b.weeks):
                continue
            # 节次有交叠
            if max(a.lesson_start, b.lesson_start) <= min(a.lesson_end, b.lesson_end):
                if (
                    a.kind == b.kind == "course"
                    and a.location.strip()
                    and a.location.strip() == b.location.strip()
                    and (not a.campus or not b.campus or a.campus.strip() == b.campus.strip())
                ):
                    same_classroom.append(
                        {"a": a.to_dict(), "b": b.to_dict(), "weekday": a.weekday}
                    )
                else:
                    overlaps.append(
                        {"a": a.to_dict(), "b": b.to_dict(), "weekday": a.weekday}
                    )

    # 空闲时段：一周内所有非行课时段（简化：以课表覆盖的周次、按天/节次求差集）
    free = _free_slots(slots_a, slots_b)
    both_free = free
    return {
        "week": week,
        "same_classroom": same_classroom,
        "both_free": both_free,
        "overlaps": overlaps,
    }


_DAYS = 7
_DEFAULT_LESSON = 12
_MAX_LESSON = 24


def _occupied_intervals(slots: list[CourseSlot], weekday: int) -> list[tuple[int, int]]:
    return [
        (s.lesson_start, s.lesson_end)
        for s in slots
        if s.weekday == weekday
    ]


def _free_slots(slots_a: list[CourseSlot], slots_b: list[CourseSlot]) -> list[dict]:
    """返回 A、B 都空闲的时间段（按天、按连续节次）。"""
    max_lesson = min(
        _MAX_LESSON,
        max([
            _DEFAULT_LESSON,
            *(slot.lesson_end for slot in [*slots_a, *slots_b]),
        ]),
    )
    result: list[dict] = []
    for day in range(_DAYS):
        occupied = sorted(
            _occupied_intervals(slots_a, day) + _occupied_intervals(slots_b, day)
        )
        merged: list[tuple[int, int]] = []
        for s, e in occupied:
            if merged and s <= merged[-1][1] + 1:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))
            else:
                merged.append((s, e))
        free_intervals: list[tuple[int, int]] = []
        cursor = 1
        for s, e in merged:
            if cursor <= s - 1:
                free_intervals.append((cursor, s - 1))
            cursor = max(cursor, e + 1)
        if cursor <= max_lesson:
            free_intervals.append((cursor, max_lesson))
        for s, e in free_intervals:
            result.append(
                {"weekday": day, "lesson_start": s, "lesson_end": e}
            )
    return result


# ---------- 文件解析 ----------

class ScheduleParseError(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(message)


def parse_schedule(data: bytes, filename: str) -> dict:
    """根据文件名识别格式并解析为 CourseSlot 列表。

    返回 {"slots": [...], "format": "ics"|"txt"}。
    """
    name = filename.lower()
    if name.endswith(".ics"):
        return {"slots": [s.to_dict() for s in parse_ics(data)], "format": "ics"}
    if name.endswith(".txt"):
        return {"slots": [s.to_dict() for s in parse_txt(data)], "format": "txt"}
    if name.endswith(".pdf"):
        raise ScheduleParseError(
            "PDF_UNSUPPORTED",
            "PDF 请使用课表页的 PDF 预览导入，不会保存原文件",
        )
    raise ScheduleParseError(
        "UNSUPPORTED_FORMAT", "仅支持 .ics / .txt 文件（PDF 暂未支持）"
    )


def _ics_datetime(value) -> datetime:
    """把 ICS 的 date/datetime 统一成北京时间的朴素 datetime。

    带时区的 DTSTART/DTEND（例如来自 UTC 导出的 ICS）先换算到
    Asia/Shanghai，再进行星期和节次映射；浮动时间按本地墙上时间处理。
    """
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(_BEIJING).replace(tzinfo=None)
        return value
    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time())
    raise ValueError("ICS 时间不是有效的 date/datetime")


def _ics_date(value) -> date | None:
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(_BEIJING)
        return value.date()
    if isinstance(value, date):
        return value
    return None


def parse_ics(data: bytes) -> list[CourseSlot]:
    """解析 ICS 课表并合并同一课程的多条单次事件。

    支持浮动时间、带 TZID/UTC 的时间、整日事件，以及常见的
    WEEKLY/COUNT/UNTIL/INTERVAL 重复规则。若导出文件把每周拆成独立
    VEVENT（没有 RRULE），会按同一课程/星期/节次/地点合并，并把发生日期
    换算成相对第 1 周的周次，避免同一张课程卡在课表里重复出现。
    """
    from icalendar import Calendar

    if not data or not data.strip():
        raise ScheduleParseError("ICS_EMPTY", "ICS 文件为空")

    try:
        cal = Calendar.from_ical(data)
    except Exception as exc:
        raise ScheduleParseError("ICS_PARSE_FAILED", "ICS 文件格式无效，无法解析") from exc

    components = list(cal.walk("VEVENT"))
    if not components:
        raise ScheduleParseError("ICS_NO_EVENT", "ICS 中没有找到 VEVENT 课程事件")

    # 先按课程和时间归组，再按地点分开。没有明确地点且只有一个候选时
    # 兼容以往的“未知教室”导出。两个明确地点之间不得互相覆盖。
    groups: dict[tuple[str, int, int, int], dict[str, list[tuple[date, list[int]]]]] = {}
    first_day: date | None = None
    skipped = 0
    for component in components:
        try:
            dtstart = component.get("DTSTART")
            if dtstart is None or not hasattr(dtstart, "dt"):
                skipped += 1
                continue
            start = _ics_datetime(dtstart.dt)
            dtend = component.get("DTEND")
            end = _ics_datetime(dtend.dt) if hasattr(dtend, "dt") else start
            if end < start:
                skipped += 1
                continue

            weeks = _extract_weeks(component, start)
            summary = str(component.get("SUMMARY", "") or "").strip() or "未命名课程"
            location = str(component.get("LOCATION", "") or "").strip()
            key = (
                summary,
                start.weekday(),
                _time_to_lesson(start),
                _time_to_lesson(end, is_end=True),
            )
            day = start.date()
            first_day = min(first_day, day) if first_day else day
            groups.setdefault(key, {}).setdefault(location, []).append((day, weeks))
        except (ValueError, TypeError, AttributeError, KeyError) as exc:
            skipped += 1
            logger.debug("跳过无效 ICS VEVENT: %s", exc, exc_info=True)

    if first_day is None:
        raise ScheduleParseError(
            "ICS_NO_COURSE",
            "未从 ICS 中解析出有效课程，请检查事件是否包含 DTSTART、正确的结束时间和周次",
        )

    slots: list[CourseSlot] = []
    unknown = {"", "未知", "未知地点", "未知教室"}
    for (name, weekday, start_lesson, end_lesson), locations in groups.items():
        known = [room for room in locations if room not in unknown]
        by_room: dict[str, set[int]] = {}
        for room, occurrences in locations.items():
            if room in unknown and len(known) == 1:
                room = known[0]
            weeks = by_room.setdefault(room, set())
            for day, relative_weeks in occurrences:
                offset = ((day - first_day).days + first_day.weekday()) // 7
                weeks.update(offset + w for w in relative_weeks if 1 <= offset + w <= 53)
        for room, weeks in by_room.items():
            if not weeks:
                skipped += 1
                continue
            slots.append(CourseSlot(name, room, weekday, start_lesson, end_lesson, sorted(weeks)))

    if not slots:
        raise ScheduleParseError("ICS_NO_COURSE", "未从 ICS 中解析出有效课程")
    slots.sort(
        key=lambda slot: (
            slot.weekday, slot.lesson_start, slot.lesson_end, slot.name, slot.location
        ),
    )
    if skipped:
        logger.info("ICS 解析完成：有效 %s 条，跳过 %s 条 VEVENT", len(slots), skipped)
    return slots


def _time_to_lesson(dt, is_end: bool = False) -> int:
    """把时间映射到节次（近似：8:00 第一节，每 55 分钟一节）。"""
    if not hasattr(dt, "hour"):
        return 1
    minutes = dt.hour * 60 + dt.minute
    start_min = 8 * 60
    if is_end:
        # 结束时间：减 1 分钟再映射，避免边界
        minutes -= 1
    lesson = (minutes - start_min) // 55 + 1
    return max(1, min(_MAX_LESSON, lesson))


def _ics_date_list(raw) -> list[date]:
    if raw is None:
        return []
    items = raw if isinstance(raw, list) else [raw]
    dates: list[date] = []
    for item in items:
        dts = getattr(item, "dts", None)
        if dts is not None:
            for entry in dts:
                parsed = _ics_date(getattr(entry, "dt", entry))
                if parsed is not None:
                    dates.append(parsed)
        else:
            parsed = _ics_date(getattr(item, "dt", item))
            if parsed is not None:
                dates.append(parsed)
    return dates


def _extract_rrule_weeks(rrule, start: datetime) -> set[int]:
    rule = {key.upper(): value for key, value in dict(rrule).items()}
    freq_values = rule.get("FREQ") or ["WEEKLY"]
    try:
        freq = str(freq_values[0]).upper()
    except (IndexError, TypeError):
        freq = "WEEKLY"
    if freq not in {"WEEKLY", "DAILY"}:
        return {1}

    try:
        interval = max(1, int((rule.get("INTERVAL") or [1])[0]))
    except (TypeError, ValueError):
        interval = 1

    count_values = rule.get("COUNT")
    if count_values:
        try:
            occurrences = min(53, max(0, int(count_values[0])))
        except (TypeError, ValueError):
            occurrences = 0
        if occurrences:
            return {
                1 + index * interval
                for index in range(occurrences)
                if 1 + index * interval <= 53
            }

    until_values = rule.get("UNTIL")
    if until_values:
        until_date = _ics_date(until_values[0])
        if until_date is not None:
            weeks = (until_date - start.date()).days // 7
            if weeks >= 0:
                occurrences = weeks // interval + 1
                if occurrences > 0:
                    return {
                        1 + index * interval
                        for index in range(min(53, occurrences))
                        if 1 + index * interval <= 53
                    }

    return {1}


def _extract_weeks(component, start: datetime) -> list[int]:
    """提取周次列表；支持 RRULE、RDATE 与 EXDATE。"""
    rrule = component.get("RRULE")
    weeks: set[int] = _extract_rrule_weeks(rrule, start) if rrule is not None else {1}

    start_day = start.date()
    for rdate_day in _ics_date_list(component.get("RDATE")):
        delta_days = (rdate_day - start_day).days
        if delta_days >= 0:
            w = delta_days // 7 + 1
            if 1 <= w <= 53:
                weeks.add(w)

    ex_weeks: set[int] = set()
    for ex_day in _ics_date_list(component.get("EXDATE")):
        delta_days = (ex_day - start_day).days
        if delta_days >= 0:
            w = delta_days // 7 + 1
            if 1 <= w <= 53:
                ex_weeks.add(w)

    return sorted(w for w in (weeks - ex_weeks) if 1 <= w <= 53)


def parse_txt(data: bytes) -> list[CourseSlot]:
    """解析 ZJUT TXT 课表。

    示例格式（每行一门课，制表符或空格分隔星期与单元格内容）：
    <星期> <单元格内容>
    单元格内容格式：课程名★ (3-5节)1-11周/校区:下沙校区/场地:2-N130/教师:xxx
    """
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        try:
            text = data.decode("gbk")
        except UnicodeDecodeError as exc:
            raise ScheduleParseError("TXT_DECODE_FAILED", "无法识别文件编码") from exc

    slots: list[CourseSlot] = []
    weekday_map = {
        "周一": 0, "星期一": 0, "礼拜一": 0,
        "周二": 1, "星期二": 1, "礼拜二": 1,
        "周三": 2, "星期三": 2, "礼拜三": 2,
        "周四": 3, "星期四": 3, "礼拜四": 3,
        "周五": 4, "星期五": 4, "礼拜五": 4,
        "周六": 5, "星期六": 5, "礼拜六": 5,
        "周日": 6, "周天": 6, "星期日": 6, "星期天": 6, "礼拜日": 6,
    }

    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        # 尝试按星期前缀解析：如 "周一\t课程名★..."
        weekday = None
        cell = line
        for key, val in weekday_map.items():
            if line.startswith(key):
                weekday = val
                cell = line[len(key):].strip(" \t:：")
                break
        if weekday is None:
            # 无星期前缀，尝试按 tab 分割（第一列是星期索引 0-6）
            parts = line.split("\t")
            if len(parts) >= 2 and parts[0].strip().isdigit():
                idx = int(parts[0].strip())
                if 0 <= idx <= 6:
                    weekday = idx
                    cell = parts[1].strip()

        if weekday is None:
            continue

        parsed = parse_zjut_cell(cell, weekday)
        slots.extend(parsed)

    if not slots:
        raise ScheduleParseError("TXT_NO_COURSE", "未从文件中解析出课程，请检查格式")
    return slots
