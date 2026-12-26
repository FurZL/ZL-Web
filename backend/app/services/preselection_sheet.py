"""解析教务处公开的课程信息表。只取课程列，排课时间不完整的教学班仍供核对。"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from contextlib import closing
from io import BytesIO, StringIO
from pathlib import Path
from zipfile import ZipFile

import openpyxl
import xlrd
from defusedxml.ElementTree import iterparse
from openpyxl.utils.cell import range_boundaries

from app.services.schedule import CourseSlot, parse_weeks

MAX_SHEET_BYTES = 12 * 1024 * 1024
MAX_COURSES = 15_000
_MAX_ROWS = 50_000
_MAX_COLS = 160
_MAX_CELLS = 1_500_000
_MAX_EXPANDED = 128 * 1024 * 1024
_MAX_CHARS = 12 * 1024 * 1024
_MAX_SLOTS = 32
_MAX_TEXT = 2048


class SheetError(ValueError):
    """可直接提示给管理员的错误，不携带原文或库异常。"""


_ALIASES = {
    "name": ("课程名称", "课程名", "课程中文名称", "课程"),
    "code": ("课程代码", "课程号", "课程编号", "课程编码", "课号"),
    "group": (
        "教学班号",
        "教学班编号",
        "教学班代码",
        "选课课号",
        "教学班名称",
        "教学班",
        "教学班名",
    ),
    "teacher": (
        "任课教师",
        "教师姓名",
        "教师名称",
        "教师",
        "授课教师",
        "教学班教师",
        "上课教师",
        "主讲教师",
    ),
    "academic_year": ("学年",),
    "semester": ("学期",),
    "selection": ("选课标记",),
    "capacity": ("教学班容量",),
    "credits": ("学分", "课程学分"),
    "campus": ("上课校区", "校区", "开课校区", "所属校区"),
    "time": ("上课时间", "上课时间安排", "授课时间", "排课时间", "上课时段", "时间"),
    "location": (
        "上课地点",
        "教学地点",
        "上课教室",
        "教室",
        "上课场地",
        "场地",
        "地点",
        "场地名称",
    ),
    "category": (
        "课程类别",
        "课程性质",
        "课程类型",
        "课程分类",
        "选课类别",
        "课程归属",
        "课程模块",
    ),
    "audience": (
        "面向对象",
        "选课对象",
        "开课对象",
        "面向专业",
        "允许选课专业",
        "选课要求",
        "选课限制",
    ),
    "day": ("星期", "星期几", "周几", "上课星期"),
    "weeks": ("上课周次", "周次", "教学周", "上课周", "起止周", "起讫周", "排课周次"),
    "lesson": ("节次", "上课节次", "起始节次", "开始节次", "开始节"),
    "end": ("结束节次", "结束节", "终止节次"),
}
_PUBLIC = (
    "code",
    "name",
    "group",
    "teacher",
    "campus",
    "credits",
    "time",
    "location",
    "category",
    "audience",
)
_PRIVATE = re.compile(
    r"学生姓名|学生学号|^(学号|姓名|考号|成绩|联系方式)[:*]?$|身份证|联系电话|手机号|选课记录表|学生名单"
)
_TERM = re.compile(r"(20\d\d)(?:[-—–~/至](20\d\d))?学年(?:度)?第?([一二三123])学期")
_DAY = re.compile(r"(?:星期|礼拜|(?<!\d)周)([一二三四五六日天1-7])")
_LESSON = re.compile(r"第?(\d+(?:[-,]\d+)*)节")
_SEP = re.compile(r"[;\n；]+")
_CANON = str.maketrans("，、～~—–至到", ",,------")
_UNCERTAIN = "时间待核对，请查阅原表"


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


def _string(value: object, fmt: str) -> str:
    if value is None:
        return ""
    if isinstance(value, (int, float)) and int(value) == value:
        # 课程号和教学班号常用自定义的 000000 数字格式保存前导零。
        value = str(int(value))
        if re.fullmatch("0{1,32}", fmt):
            value = value.zfill(len(fmt))
    text = str(value).strip()
    if len(text) > _MAX_TEXT:
        raise SheetError("单元格过长，请检查是否上传了课程信息表。")
    return text


def _xlsx_layout(archive: ZipFile, path: str) -> list[tuple[int, int, int, int]]:
    """只读模式不提供合并范围。流式读取范围，并限制稀疏工作表的实际行列。"""
    spans = []
    with archive.open(path) as stream:
        for _, node in iterparse(stream, forbid_dtd=True):
            if node.tag.endswith("}row") and (
                int(node.get("r", 0)) > _MAX_ROWS or len(node) > _MAX_COLS
            ):
                raise SheetError("课程表行列过多，请精简空白行列。")
            if node.tag.endswith("}mergeCell"):
                spans.append(range_boundaries(node.attrib["ref"]))
                if len(spans) > _MAX_ROWS:
                    raise SheetError("合并单元格过多，请检查文件。")
            node.clear()
    return spans


def _expand(rows, spans) -> Iterator[list[str | None]]:
    # 只延续表中明确纵向合并的值。普通空格不沿用上一行的课号或时间。
    starts = {}
    for col, first, right, last in spans:
        if col == right and first < last:
            if col > _MAX_COLS or last > _MAX_ROWS:
                raise SheetError("合并单元格超出范围，请精简空白行列。")
            starts.setdefault(first, []).append((col - 1, last))
    active = {}
    for number, values in enumerate(rows, 1):
        if number > _MAX_ROWS or len(values) > _MAX_COLS:
            raise SheetError("课程表行列过多，请精简空白行列。")
        for idx, last in starts.get(number, []):
            if idx < len(values):
                active[idx] = (last, values[idx])
        for idx, (last, value) in list(active.items()):
            if number > last:
                del active[idx]
            else:
                if idx >= len(values):
                    values.extend([""] * (idx + 1 - len(values)))
                values[idx] = value
        yield values


def _xlsx(data: bytes):
    with ZipFile(BytesIO(data)) as archive:
        files = archive.infolist()
        if (
            len(files) > 512
            or len({f.filename for f in files}) != len(files)
            or sum(f.file_size for f in files) > _MAX_EXPANDED
            # 共享文本、样式等会在逐行处理之前读入内存。
            or sum(f.file_size for f in files if not f.filename.startswith("xl/worksheets/"))
            > _MAX_EXPANDED // 4
            or any(f.flag_bits & 1 or f.filename.lower().endswith(".bin") for f in files)
        ):
            raise SheetError("工作簿过大或含加密、嵌入对象，请另存为普通 Excel 表格。")
        with closing(
            openpyxl.load_workbook(BytesIO(data), read_only=True, keep_links=False)
        ) as book:
            for sheet in book.worksheets:
                if sheet.sheet_state != "visible":
                    continue
                spans = _xlsx_layout(archive, sheet._worksheet_path)
                sheet.reset_dimensions()
                rows = (
                    [
                        None if c.data_type in ("f", "e") else _string(c.value, c.number_format)
                        for c in row
                    ]
                    for row in sheet.iter_rows()
                )
                yield sheet.title, _expand(rows, spans)


def _xls(data: bytes):
    with xlrd.open_workbook(
        file_contents=data,
        on_demand=True,
        formatting_info=True,
        ragged_rows=True,
        logfile=StringIO(),
    ) as book:
        for pos in range(book.nsheets):
            sheet = book.sheet_by_index(pos)
            if sheet.visibility:
                book.unload_sheet(pos)
                continue
            if sheet.nrows > _MAX_ROWS or sheet.ncols > _MAX_COLS:
                raise SheetError("课程表行列过多，请精简空白行列。")
            spans = [(a + 1, r + 1, b, s) for r, s, a, b in sheet.merged_cells]
            rows = (
                [
                    None
                    if cell.ctype == xlrd.XL_CELL_ERROR
                    else _string(
                        cell.value,
                        book.format_map[book.xf_list[cell.xf_index].format_key].format_str,
                    )
                    for cell in row
                ]
                for row in sheet.get_rows()
            )
            yield sheet.name, _expand(rows, spans)
            book.unload_sheet(pos)


def _weekday(value: str) -> int | None:
    day = re.sub(r"^(星期|周|礼拜)", "", value)
    if day == "天":
        day = "日"
    if len(day) == 1 and day in "一二三四五六日":
        return "一二三四五六日".index(day)
    if re.fullmatch("[1-7]", day):
        return int(day) - 1
    return None


def _periods(text: str) -> list[tuple[int, int]] | None:
    text = text.removeprefix("第").removesuffix("节")
    # “1,2,3”表示连续三节。“1-2,10-11”是同一日两次上课，不能填满中间的空档。
    if re.fullmatch(r"\d{1,2}(?:,\d{1,2})*", text):
        numbers = [int(n) for n in text.split(",")]
        start, end = numbers[0], numbers[-1]
        if not 1 <= start <= end <= 24 or list(range(start, end + 1)) != numbers:
            return None
        return [(start, end)]
    if not re.fullmatch(r"\d{1,2}-\d{1,2}(?:,\d{1,2}-\d{1,2})*", text):
        return None
    ranges = []
    for part in text.split(","):
        start, end = map(int, part.split("-"))
        if not 1 <= start <= end <= 24 or (ranges and start <= ranges[-1][1]):
            return None
        ranges.append((start, end))
    return ranges


def _parse_time(text: str, day: str, lesson: str, end: str, weeks: str):
    text = text.replace("节-第", "-").replace("-第", "-")
    match = _DAY.search(text)
    if match:
        if day and _weekday(day) != _weekday(match[1]):
            return None
        day = match[1]
        text = text[: match.start()] + text[match.end() :]
    weekday = _weekday(day)
    if weekday is None:
        return None
    if end:
        lesson = lesson.removesuffix("节") + "-" + end.removeprefix("第")
    match = _LESSON.search(text)
    if match:
        if lesson and _periods(lesson) != _periods(match[1]):
            return None
        lesson = match[1]
        text = text[: match.start()] + text[match.end() :]
    elif not lesson and weeks:
        lesson, text = text, ""
    bounds = _periods(lesson)
    if not bounds:
        return None
    text = re.sub(r"\|([单双])周", r"(\1)", text)
    text = text.replace("()", "").replace("{}", "").strip(",;{}[]")
    if text.startswith("(") and text.endswith(")"):
        text = text[1:-1]
    if text and "周" not in text:
        return None
    numbers = parse_weeks(text or weeks, week_column=True)
    if not numbers or (weeks and numbers != parse_weeks(weeks, week_column=True)):
        return None
    return weekday, bounds, numbers


def _times(row: dict[str, str]) -> list[dict]:
    fields = ("time", "day", "lesson", "end", "weeks", "location")
    columns = [_SEP.split(row.get(k, "").rstrip(";；")) for k in fields]
    length = max(map(len, columns))
    if length > _MAX_SLOTS or any(len(c) not in (1, length) for c in columns):
        return []
    slots = []
    for line in zip(*(c * length if len(c) == 1 else c for c in columns), strict=True):
        parsed = _parse_time(*(_compact(v).translate(_CANON) for v in line[:-1]))
        if not parsed:
            # 不能只展示解析成功的一部分，否则可能漏掉冲突。
            return []
        weekday, ranges, weeks = parsed
        if len(slots) + len(ranges) > _MAX_SLOTS:
            return []
        for start, end in ranges:
            slot = CourseSlot(
                row["name"], line[-1].strip(), weekday, start, end, weeks, row.get("campus") or None
            )
            slots.append(slot.to_dict())
    return slots


def _term(text: str, expected_term: str | None) -> None:
    if expected_term:
        for year, end, sem in _TERM.findall(_compact(text)):
            number = sem.translate(str.maketrans("一二三", "123"))
            if (end and int(end) != int(year) + 1) or expected_term != f"{year}-{number}":
                raise SheetError("课程信息表的学期与通知不符，请核对附件。")


def _headers(row: list[str | None]) -> dict[str, int]:
    columns = {_compact(s or "").rstrip("*:"): idx for idx, s in enumerate(row)}
    # 同一页也可能在课程表后附上学生分班名单。
    if any(_PRIVATE.fullmatch(s) for s in columns):
        raise SheetError("请移除学生名单、个人信息或选课记录表。")
    return {
        field: next(columns[s] for s in labels if s in columns)
        for field, labels in _ALIASES.items()
        if any(s in columns for s in labels)
    }


def _eligible(values: dict[str, str], expected_term: str | None) -> bool:
    if expected_term:
        year, half = expected_term.split("-")
        if "academic_year" in values:
            actual = _compact(values["academic_year"]).removesuffix("学年")
            actual = re.sub("[—–~/至]", "-", actual)
            if actual not in (year, f"{year}-{int(year) + 1}"):
                raise SheetError("表内学年与选课通知不符，请核对课程信息表。")
        if "semester" in values:
            actual = _compact(values["semester"]).removeprefix("第").removesuffix("学期")
            if actual.translate(str.maketrans("一二", "12")) != half:
                raise SheetError("表内学期与选课通知不符，请核对课程信息表。")
    if "selection" not in values:
        return True
    marker = _compact(values["selection"])
    if marker not in ("可选", "不可选"):
        raise SheetError("选课标记为空或无法识别，请核对课程信息表。")
    return marker == "可选"


def _add_course(courses: dict, values: dict[str, str]) -> None:
    item = {k: values.get(k, "") for k in _PUBLIC}
    if values.get("capacity"):
        capacity = _compact(values["capacity"])
        if not re.fullmatch(r"[0-9]{1,6}", capacity):
            raise SheetError("教学班容量应为非负整数，请核对课程信息表。")
        item["capacity"] = int(capacity)
    if len(item["name"]) > 255 or len(item["location"]) > 255 or len(item["campus"]) > 128:
        raise SheetError("课程名称、地点或校区过长，请核对列名。")
    extra = []
    if values.get("day"):
        day = values["day"]
        extra.append(day if day.startswith(("星期", "礼拜", "周")) else "星期" + day)
    if values.get("lesson"):
        lesson = values["lesson"]
        if values.get("end"):
            lesson += "-" + values["end"]
        extra.append(lesson if lesson.endswith("节") else lesson + "节")
    if values.get("weeks"):
        weeks = values["weeks"]
        extra.append(weeks if "周" in weeks else weeks + "周")
    item["time"] = " ".join(filter(None, [item["time"], *extra]))
    slots = _times(values)
    # 只有课程、教学班、授课者等均一致才归并。同名或只有课号的多行须分开。
    key = tuple(v for k, v in item.items() if k not in ("time", "location"))
    if not item["code"] or not item["group"]:
        key += (item["time"], item["location"])
    if key not in courses:
        if len(courses) >= MAX_COURSES:
            raise SheetError(f"教学班数量超过 {MAX_COURSES}，请分学期整理。")
        courses[key] = {**item, "slots": slots, "warning": "" if slots else _UNCERTAIN}
        return
    existing = courses[key]
    for field in ("time", "location"):
        if (
            item[field]
            and item[field] != existing[field]
            and item[field] not in existing[field].split("；")
        ):
            existing[field] = "；".join(filter(None, [existing[field], item[field]]))
            if len(existing[field]) > _MAX_TEXT:
                raise SheetError("同一教学班的排课信息过长，请核对教学班编号。")
    if not slots or existing["warning"]:
        existing.update(slots=[], warning=_UNCERTAIN)
    else:
        existing["slots"].extend(s for s in slots if s not in existing["slots"])
        if len(existing["slots"]) > _MAX_SLOTS:
            existing.update(slots=[], warning=_UNCERTAIN)


def parse_course_sheet(
    data: bytes, filename: str, *, expected_term: str | None = None
) -> tuple[list[dict], list[str]]:
    """提取各工作表中排课清单，拒收学生记录表或不可用的整份附件。"""
    if not data or len(data) > MAX_SHEET_BYTES:
        raise SheetError("文件为空或超过 12 MB。")
    reader = {".xlsx": _xlsx, ".xls": _xls}.get(Path(filename).suffix.lower())
    if reader is None:
        raise SheetError("请上传 .xlsx 或 .xls 格式的课程信息表。")
    if _PRIVATE.search(filename):
        raise SheetError("请上传公开课程信息表，不能使用学生名单或选课记录表。")
    _term(filename, expected_term)
    courses = {}
    skipped = missing = excluded = cells = rows = chars = 0
    try:
        with closing(reader(data)) as sheets:
            for index, (title, lines) in enumerate(sheets):
                if index >= 32:
                    raise SheetError("工作表数量超过 32，请仅保留课程信息。")
                columns = {}
                _term(title, expected_term)
                for line in lines:
                    rows += 1
                    cells += len(line)
                    # 共享文本和跨行合并均能让很小的附件展开成巨量内容。
                    chars += sum(len(c) for c in line if c)
                    if rows > _MAX_ROWS or cells > _MAX_CELLS or chars > _MAX_CHARS:
                        raise SheetError("表格内容过多，请仅保留课程信息。")
                    if not any(line):
                        continue
                    labels = _headers(line)
                    header = "name" in labels and not labels.keys().isdisjoint(
                        {"group", "time", "day", "lesson"}
                    )
                    if not columns or header:
                        if _PRIVATE.search(title) or any(
                            _PRIVATE.search(_compact(c or "")) for c in line
                        ):
                            raise SheetError("请移除学生名单、个人信息或选课记录表。")
                        for value in line:
                            _term(value or "", expected_term)
                        if header:
                            columns = labels
                        continue
                    values = {
                        key: line[ix] if ix < len(line) else "" for key, ix in columns.items()
                    }
                    if None in values.values():
                        raise SheetError("课程列含公式或错误值，请粘贴为值后重新上传。")
                    if not values["name"]:
                        missing += 1
                        continue
                    if not _eligible(values, expected_term):
                        excluded += 1
                        continue
                    _add_course(courses, values)
                if not columns:
                    skipped += 1
    except SheetError:
        raise
    except Exception:
        raise SheetError("Excel 文件损坏、加密或格式不匹配，请重新导出。") from None
    if not courses:
        raise SheetError("未找到课程，请检查课程名称、教学班和上课时间等列。")
    warnings = []
    if excluded:
        warnings.append(f"已排除校方标为不可选的 {excluded} 行。")
    if skipped:
        warnings.append(f"{skipped} 张工作表未识别出课程表头，已跳过。")
    if missing:
        warnings.append(f"{missing} 行缺少课程名称，已跳过。")
    pending = sum(bool(item["warning"]) for item in courses.values())
    if pending:
        warnings.append(f"{pending} 个教学班未排课或时间不完整，请核对原表。")
    return list(courses.values()), warnings
