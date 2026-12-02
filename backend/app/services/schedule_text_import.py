"""HTML / CSV 课表解析。

这里只做一次性内存解析，不保存原始网页、表格或账号信息。
解析目标是把教务页面里常见的“星期 × 节次”表格，以及带表头的 CSV，
统一转换为前端使用的 ScheduleSlot（内部 CourseSlot）。
"""

from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from pathlib import Path

from lxml import html as lxml_html

from app.services.schedule import CourseSlot, ScheduleParseError

MAX_TEXT_BYTES = 2 * 1024 * 1024
MAX_LESSON = 24
MAX_WARNINGS = 50

_WEEKDAY_LABELS = {
    "周一": 0,
    "星期一": 0,
    "礼拜一": 0,
    "monday": 0,
    "mon": 0,
    "周二": 1,
    "星期二": 1,
    "礼拜二": 1,
    "tuesday": 1,
    "tue": 1,
    "周三": 2,
    "星期三": 2,
    "礼拜三": 2,
    "wednesday": 2,
    "wed": 2,
    "周四": 3,
    "星期四": 3,
    "礼拜四": 3,
    "thursday": 3,
    "thu": 3,
    "周五": 4,
    "星期五": 4,
    "礼拜五": 4,
    "friday": 4,
    "fri": 4,
    "周六": 5,
    "星期六": 5,
    "礼拜六": 5,
    "saturday": 5,
    "sat": 5,
    "周日": 6,
    "周天": 6,
    "星期日": 6,
    "星期天": 6,
    "礼拜日": 6,
    "sunday": 6,
    "sun": 6,
}

_HEADER_ALIASES = {
    "name": ("课程", "课程名称", "课程名", "名称", "科目", "course", "name", "title"),
    "weekday": ("星期", "星期几", "周几", "weekday", "day"),
    "start": ("开始节次", "开始节", "起始节次", "起始节", "节次", "开始", "start", "lesson_start"),
    "end": ("结束节次", "结束节", "终止节次", "结束", "end", "lesson_end"),
    "weeks": ("周次", "上课周次", "教学周", "weeks", "week"),
    "location": ("地点", "教室", "上课地点", "上课教室", "场地", "location", "room"),
    "campus": ("校区", "campus"),
}

_LOCATION_RE = re.compile(r"(?:上课)?(?:地点|教室|场地)\s*[:：]\s*([^\n;；,，]+)", re.I)
_CAMPUS_RE = re.compile(r"校区\s*[:：]\s*([^\n;；,，]+)", re.I)
_LESSON_RE = re.compile(r"第?\s*(\d{1,2})\s*(?:[-—–~至]\s*(\d{1,2}))?\s*节?")
_DAY_RE = re.compile(r"(?:周|星期|礼拜)[一二三四五六日天]")
_SINGLE_WEEK_RE = re.compile(r"第?\s*(\d{1,2})\s*周")
_RANGE_WEEK_RE = re.compile(r"第?\s*(\d{1,2})\s*[-—–~至]\s*(\d{1,2})\s*周")
_LIST_WEEK_RE = re.compile(
    r"\d{1,2}(?:\s*[-—–~至]\s*\d{1,2})?(?:\s*[,，]\s*\d{1,2}(?:\s*[-—–~至]\s*\d{1,2})?)*\s*周"
)


@dataclass
class TextImportResult:
    slots: list[CourseSlot] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    suggested_name: str = "导入课表"
    format: str = "html"


def _decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ScheduleParseError("TEXT_DECODE_FAILED", "无法识别文件编码，请另存为 UTF-8 后重试")


def _clean(value: str) -> str:
    return re.sub(r"[\u00a0\u3000]+", " ", value or "").strip()


def _weekday(value: str) -> int | None:
    text = _clean(value).lower().replace(" ", "")
    for label, weekday in _WEEKDAY_LABELS.items():
        if text == label or label in text:
            return weekday
    if text.isdigit():
        number = int(text)
        # 兼容 1-7 表示周一到周日；0 按 JavaScript 习惯视为周日。
        if 1 <= number <= 7:
            return number - 1
        if number == 0:
            return 6
    return None


def _parse_weeks_text(text: str) -> list[int]:
    normalized = _clean(text)
    weeks: set[int] = set()
    for match in _RANGE_WEEK_RE.finditer(normalized):
        start, end = int(match.group(1)), int(match.group(2))
        if 1 <= start <= end <= 53:
            weeks.update(range(start, end + 1))
    for match in _LIST_WEEK_RE.finditer(normalized):
        value = match.group(0).replace("周", "").replace(" ", "").replace("，", ",")
        for part in value.split(","):
            if not part:
                continue
            if "-" in part or "—" in part or "–" in part or "~" in part or "至" in part:
                bits = re.split(r"[-—–~至]", part)
                if len(bits) == 2 and bits[0].isdigit() and bits[1].isdigit():
                    start, end = int(bits[0]), int(bits[1])
                    if 1 <= start <= end <= 53:
                        weeks.update(range(start, end + 1))
            elif part.isdigit():
                week = int(part)
                if 1 <= week <= 53:
                    weeks.add(week)
    for match in _SINGLE_WEEK_RE.finditer(normalized):
        week = int(match.group(1))
        if 1 <= week <= 53:
            weeks.add(week)
    if "单周" in normalized:
        weeks = {week for week in weeks if week % 2 == 1}
    if "双周" in normalized:
        weeks = {week for week in weeks if week % 2 == 0}
    if not weeks:
        # 没有写周次的课程按“每周”处理，与旧 ICS/TXT 的空周次语义一致。
        return []
    return sorted(weeks)


def _lesson_range(text: str) -> tuple[int, int] | None:
    match = _LESSON_RE.search(_clean(text))
    if not match:
        return None
    start = int(match.group(1))
    end = int(match.group(2) or start)
    if not (1 <= start <= end <= MAX_LESSON):
        return None
    return start, end


def _find_location(text: str) -> str:
    match = _LOCATION_RE.search(text)
    if match:
        return _clean(match.group(1))
    for line in text.splitlines():
        value = _clean(line)
        if (
            not value
            or _DAY_RE.search(value)
            or "周" in value
            or re.search(r"教师|老师|学分|课程", value)
        ):
            continue
        if re.search(r"(?:楼|教|室|馆|场|校区|中心|[A-Za-z]?\d+[-A-Za-z0-9])", value):
            return value
    return ""


def _course_name(text: str) -> str:
    # 有些表格单元格没有 br，课程名、周次、教室会黏成一行；先按周次/地点截断。
    compact = re.sub(r"\s+", " ", text).strip()
    stop = re.search(
        r"(?:第?\s*\d{1,2}\s*(?:[-—–~至]\s*\d{1,2})?\s*周|周次|教师|老师|学分|课程性质|考试|人数|校区|地点|教室|场地)",
        compact,
    )
    if stop:
        candidate = compact[: stop.start()].strip()
        candidate = re.sub(r"^(?:课程|课程名称|名称)\s*[:：]\s*", "", candidate).strip()
        candidate = re.sub(r"[★●○◆◇]+$", "", candidate).strip()
        if candidate:
            return candidate
    for line in text.splitlines():
        value = _clean(line)
        if not value:
            continue
        if _DAY_RE.search(value) or "周" in value:
            continue
        if _LOCATION_RE.search(value) or _CAMPUS_RE.search(value):
            continue
        if re.search(r"教师|老师|学分|课程性质|考试|人数", value):
            continue
        value = re.sub(r"^(?:课程|课程名称|名称)\s*[:：]\s*", "", value)
        value = re.sub(r"[★●○◆◇]+$", "", value).strip()
        if value:
            return value
    return ""


def _slot_from_cell(
    text: str,
    weekday: int,
    lesson_start: int,
    lesson_end: int,
    warnings: list[str],
) -> CourseSlot | None:
    text = _clean(text).replace("\r", "")
    if not text:
        return None
    weeks = _parse_weeks_text(text)
    name = _course_name(text)
    if not name:
        warnings.append("有一个单元格只包含周次/地点，缺少课程名，已跳过")
        return None
    location = _find_location(text)
    campus_match = _CAMPUS_RE.search(text)
    return CourseSlot(
        name=name,
        location=location,
        weekday=weekday,
        lesson_start=lesson_start,
        lesson_end=lesson_end,
        weeks=weeks,
        campus=_clean(campus_match.group(1)) if campus_match else None,
    )


def _html_cell_text(cell) -> str:
    # text_content() 会丢掉 <br>，这里把 br/块级换行补成真正的换行。
    for br in cell.xpath(".//br"):
        br.tail = "\n" + (br.tail or "")
    for block in cell.xpath(".//p|.//div"):
        block.tail = "\n" + (block.tail or "")
    return "\n".join(line.strip() for line in cell.text_content().splitlines() if line.strip())


def _table_grid(table) -> list[list[dict]]:
    """展开 rowspan/colspan，返回每一行的文本/占位信息。"""
    rows: list[list[dict]] = []
    pending: dict[int, dict] = {}
    for tr in table.xpath("./tr|./thead/tr|./tbody/tr"):
        row: list[dict] = []
        sources = list(tr.xpath("./th|./td"))
        carried = set(pending)
        col = 0
        source_index = 0
        while source_index < len(sources) or col in pending:
            if col in pending:
                cell = pending.pop(col)
                row.append({**cell, "origin": False})
                col += 1
                continue
            source = sources[source_index]
            source_index += 1
            try:
                colspan = max(1, int(source.get("colspan", "1")))
                rowspan = max(1, int(source.get("rowspan", "1")))
            except ValueError:
                colspan, rowspan = 1, 1
            text = _html_cell_text(source)
            for offset in range(colspan):
                row.append(
                    {
                        "text": text,
                        "span": rowspan,
                        "colspan": colspan,
                        "origin": offset == 0,
                    }
                )
                if rowspan > 1:
                    pending[col + offset] = {
                        "text": text,
                        "span": rowspan,
                        "colspan": colspan,
                        "remaining": rowspan - 1,
                    }
            col += colspan
        rows.append(row)
        # 只递减在本行开始前就存在的跨行占位；本行新建的占位从下一行开始算。
        for key in list(carried):
            if key not in pending:
                continue
            pending[key]["remaining"] -= 1
            if pending[key]["remaining"] <= 0:
                pending.pop(key, None)
    return rows


def _parse_html(data: bytes) -> TextImportResult:
    try:
        document = lxml_html.document_fromstring(_decode(data))
    except Exception as exc:
        raise ScheduleParseError("HTML_PARSE_FAILED", "HTML 课表文件格式无效，无法解析") from exc
    title = _clean(" ".join(document.xpath("//title//text()")))
    slots: list[CourseSlot] = []
    warnings: list[str] = []
    seen: set[tuple] = set()
    used_table = False

    for table in document.xpath("//table"):
        rows = _table_grid(table)
        if len(rows) < 2:
            continue
        header_index = -1
        columns: dict[int, int] = {}
        for row_index, row in enumerate(rows[:6]):
            current: dict[int, int] = {}
            for col, cell in enumerate(row):
                weekday = _weekday(cell["text"].splitlines()[0] if cell["text"] else "")
                if weekday is not None:
                    current[col] = weekday
            if len(current) >= 2:
                header_index = row_index
                columns = current
                break
        if header_index < 0 or not columns:
            continue

        # 节次优先读每行前两列的“第 N 节”，否则按表头后的行号顺序推算。
        lesson_rows: list[int] = []
        sequential = 0
        for row in rows[header_index + 1 :]:
            found = None
            for cell in row[:2]:
                if not cell.get("origin", True):
                    continue
                found = _lesson_range(cell["text"])
                if found:
                    break
            sequential += 1
            lesson_rows.append(found[0] if found else min(MAX_LESSON, sequential))

        for offset, row in enumerate(rows[header_index + 1 :]):
            lesson = lesson_rows[offset]
            for col, weekday in columns.items():
                if col >= len(row):
                    continue
                cell = row[col]
                if not cell.get("origin", True) or not cell["text"].strip():
                    continue
                end = min(MAX_LESSON, lesson + max(1, int(cell.get("span", 1))) - 1)
                slot = _slot_from_cell(cell["text"], weekday, lesson, end, warnings)
                if not slot:
                    continue
                key = (
                    slot.name,
                    slot.weekday,
                    slot.lesson_start,
                    slot.lesson_end,
                    tuple(slot.weeks),
                )
                if key in seen:
                    continue
                seen.add(key)
                slots.append(slot)
        used_table = True
        if slots:
            break

    if not used_table:
        raise ScheduleParseError(
            "HTML_NO_TABLE",
            "未在 HTML 中识别出「星期 × 节次」课表，请保存教务课表页面后重试",
        )
    if not slots:
        raise ScheduleParseError(
            "HTML_NO_COURSE",
            "识别到课表结构，但没有提取到课程；请确认页面包含课程名和周次",
        )
    return TextImportResult(
        slots=slots,
        warnings=warnings[:MAX_WARNINGS],
        suggested_name=title[:120] or "HTML 导入课表",
        format="html",
    )


def _normalize_header(value: str) -> str:
    return re.sub(r"[\s_]+", "", (value or "").strip().lower().replace("\ufeff", ""))


def _header_field(value: str) -> str | None:
    normalized = _normalize_header(value)
    # 先精确匹配，避免“结束节次”被“节次/开始”这类泛化别名抢走。
    for field_name, aliases in _HEADER_ALIASES.items():
        for alias in aliases:
            if normalized == _normalize_header(alias):
                return field_name
    for field_name, aliases in _HEADER_ALIASES.items():
        for alias in aliases:
            marker = _normalize_header(alias)
            if marker and marker in normalized:
                return field_name
    return None


def _parse_csv(data: bytes) -> TextImportResult:
    text = _decode(data)
    try:
        dialect = csv.Sniffer().sniff(text[:2048], delimiters=",\t;")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    if not reader.fieldnames:
        raise ScheduleParseError("CSV_EMPTY", "CSV 文件没有表头")
    fields: dict[str, str] = {}
    for raw in reader.fieldnames:
        field_name = _header_field(raw)
        if field_name and field_name not in fields:
            fields[field_name] = raw
    missing = [name for name in ("name", "weekday", "start") if name not in fields]
    if missing:
        raise ScheduleParseError(
            "CSV_HEADER_UNSUPPORTED",
            "CSV 至少需要 课程名称/课程、星期、开始节次 三列，请按模板填写",
        )

    slots: list[CourseSlot] = []
    warnings: list[str] = []
    for line_number, row in enumerate(reader, start=2):
        name = _clean(row.get(fields["name"], ""))
        if not name:
            if any(_clean(value) for value in row.values()):
                warnings.append(f"第 {line_number} 行缺少课程名，已跳过")
            continue
        weekday = _weekday(row.get(fields["weekday"], ""))
        if weekday is None:
            warnings.append(f"第 {line_number} 行星期无法识别，已跳过")
            continue
        start_value = row.get(fields.get("start", ""), "")
        lesson = _lesson_range(start_value)
        if lesson is None:
            digits = re.search(r"\d{1,2}", start_value or "")
            if not digits:
                warnings.append(f"第 {line_number} 行开始节次无法识别，已跳过")
                continue
            lesson = (int(digits.group()), int(digits.group()))
        end_value = row.get(fields.get("end", ""), "") if "end" in fields else ""
        end_lesson = _lesson_range(end_value)
        start, end = lesson
        if end_lesson:
            end = max(start, end_lesson[1])
        end = max(start, min(MAX_LESSON, int(end)))

        weeks = _parse_weeks_text(row.get(fields.get("weeks", ""), "")) if "weeks" in fields else []
        location = _clean(row.get(fields.get("location", ""), "")) if "location" in fields else ""
        campus = _clean(row.get(fields.get("campus", ""), "")) if "campus" in fields else ""
        slots.append(
            CourseSlot(
                name=name,
                location=location,
                weekday=weekday,
                lesson_start=start,
                lesson_end=end,
                weeks=weeks,
                campus=campus or None,
            )
        )

    if not slots:
        raise ScheduleParseError("CSV_NO_COURSE", "没有从 CSV 中解析出课程，请检查表头和内容")
    return TextImportResult(
        slots=slots,
        warnings=warnings[:MAX_WARNINGS],
        suggested_name=Path("导入课表").stem,
        format="csv",
    )


def parse_text_schedule(data: bytes, filename: str) -> TextImportResult:
    if not data:
        raise ScheduleParseError("TEXT_EMPTY", "文件为空")
    if len(data) > MAX_TEXT_BYTES:
        raise ScheduleParseError("TEXT_TOO_LARGE", "HTML/CSV 文件不能超过 2 MB")
    suffix = Path(filename or "").suffix.lower()
    if suffix in {".html", ".htm"}:
        result = _parse_html(data)
    elif suffix == ".csv":
        result = _parse_csv(data)
        result.suggested_name = Path(filename).stem[:120] or "CSV 导入课表"
    else:
        raise ScheduleParseError("TEXT_FORMAT_UNSUPPORTED", "仅支持 .html / .htm / .csv 文件")
    if not result.suggested_name:
        result.suggested_name = "导入课表"
    return result
