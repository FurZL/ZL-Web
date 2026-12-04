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
    for group in _WEEK_GROUP.finditer(normalized):
        if not group["unit"] and not (week_column and group.span() == (0, len(normalized))):
            continue
        parity = group["paren"] or group["after"] or group["before"] or group["before_paren"]
        for interval in group["numbers"].split(","):
            # 任意大的结束周最多取到 53，避免转换超长整数。
            bounds = [int((part.strip().lstrip("0") or "0")[:3]) for part in interval.split("-")]
            for week in range(max(1, bounds[0]), min(53, bounds[-1]) + 1):
                if not parity or week % 2 == (1 if parity == "单" else 0):
                    weeks.add(week)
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

    groups: dict[tuple[str, int, int, int], dict] = {}
    all_starts: list[datetime] = []
    skipped = 0
    for component in components:
        try:
            dtstart = component.get("DTSTART")
            if dtstart is None or not hasattr(dtstart, "dt"):
                skipped += 1
                continue
            start = _ics_datetime(dtstart.dt)

            dtend = component.get("DTEND")
            if dtend is None or not hasattr(dtend, "dt"):
                end = start
            else:
                end = _ics_datetime(dtend.dt)
            if end < start:
                skipped += 1
                continue

            has_rrule = component.get("RRULE") is not None
            weeks = _extract_weeks(component, start) if has_rrule else []
            summary = str(component.get("SUMMARY", "") or "").strip() or "未命名课程"
            location = str(component.get("LOCATION", "") or "").strip()
            key = (
                summary,
                start.weekday(),
                _time_to_lesson(start),
                _time_to_lesson(end, is_end=True),
            )
            group = groups.setdefault(
                key,
                {
                    "name": summary,
                    "locations": {},
                    "weekday": start.weekday(),
                    "lesson_start": _time_to_lesson(start),
                    "lesson_end": _time_to_lesson(end, is_end=True),
                    "weeks": set(),
                    "dates": [],
                },
            )
            group["locations"][location] = group["locations"].get(location, 0) + 1
            group["weeks"].update(weeks)
            all_starts.append(start)
            if not has_rrule:
                group["dates"].append(start)
        except (ValueError, TypeError, AttributeError, KeyError) as exc:
            skipped += 1
            logger.debug("跳过无效 ICS VEVENT: %s", exc, exc_info=True)

    if not groups:
        raise ScheduleParseError(
            "ICS_NO_COURSE",
            "未从 ICS 中解析出有效课程，请检查事件是否包含 DTSTART、正确的结束时间和周次",
        )

    slots: list[CourseSlot] = []
    base_date = min(value.date() for value in all_starts) if all_starts else None
    for group in groups.values():
        weeks = set(group["weeks"])
        dates = group["dates"]
        if not weeks and dates and base_date is not None:
            weeks = {(value.date() - base_date).days // 7 + 1 for value in dates}
        weeks = sorted(week for week in weeks if 1 <= week <= 53)
        if not weeks:
            skipped += 1
            continue
        known_locations = [
            (location, count)
            for location, count in group["locations"].items()
            if location and location not in {"未知", "未知地点", "未知教室"}
        ]
        if known_locations:
            location = max(known_locations, key=lambda item: item[1])[0]
        else:
            location = next((value for value in group["locations"] if value), "")
        slots.append(
            CourseSlot(
                name=group["name"],
                location=location,
                weekday=group["weekday"],
                lesson_start=group["lesson_start"],
                lesson_end=group["lesson_end"],
                weeks=weeks,
            )
        )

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


def _extract_weeks(component, start: datetime) -> list[int]:
    """提取周次列表；支持 COUNT、UNTIL、WEEKLY INTERVAL 的常见组合。"""
    rrule = component.get("RRULE")
    if rrule is None:
        # 无 RRULE：单次事件，按项目现有约定视为第 1 周。
        return [1]

    rule = {key.upper(): value for key, value in dict(rrule).items()}
    freq_values = rule.get("FREQ") or ["WEEKLY"]
    try:
        freq = str(freq_values[0]).upper()
    except (IndexError, TypeError):
        freq = "WEEKLY"
    if freq not in {"WEEKLY", "DAILY"}:
        return [1]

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
            return sorted(
                {
                    1 + index * interval
                    for index in range(occurrences)
                    if 1 + index * interval <= 53
                }
            )

    until_values = rule.get("UNTIL")
    if until_values:
        until_date = _ics_date(until_values[0])
        if until_date is not None:
            weeks = (until_date - start.date()).days // 7
            if weeks >= 0:
                occurrences = weeks // interval + 1
                if occurrences > 0:
                    return [1 + index * interval for index in range(min(53, occurrences))]

    return [1]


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
