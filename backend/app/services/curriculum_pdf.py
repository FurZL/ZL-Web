"""Read the course table and requirements from a ZSTU undergraduate plan PDF."""

from __future__ import annotations

import io
import re
import unicodedata
from dataclasses import asdict, dataclass, field

import pdfplumber

MAX_BYTES = 10 * 1024 * 1024
MAX_PAGES = 35
MAX_COURSES = 600

_HEADERS = {
    "code": {"课程号", "课程代码", "课程编号"},
    "name": {"课程名称", "课程名"},
    "credits": {"学分", "课程学分"},
    "category": {"课程类别", "课程类", "课程分类"},
    "nature": {"课程性质", "课程属性", "修读性质"},
    "term": {"建议学年学期", "建议修读学期", "开课学期", "修读学期", "建议学期", "学期"},
    "module": {"方向、模块、组名", "方向模块组名", "模块", "课程模块", "方向"},
}
_TITLE = re.compile(
    r"^.{2,100}(?:教学计划表|培养计划表|课程设置表|课程计划表)(?:\s*[(（].{0,25}[)）])?$"
)
_CODE = re.compile(r"(?=[A-Za-z0-9_-]{4,22}$)(?=.*\d)[A-Za-z0-9_-]+")
_NOTE = re.compile(r"学分|模块|选修|任选|限选|方向|替代|免修|先修|第二课堂")


class CurriculumPdfError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class PlanCourse:
    code: str
    name: str
    credits: float
    scope: str
    nature: str
    module: str
    term: int | None
    page: int


@dataclass
class Plan:
    title: str = ""
    courses: list[PlanCourse] = field(default_factory=list)
    targets: dict[str, float] = field(default_factory=dict)
    notes: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    start_year: int | None = None

    def to_dict(self) -> dict:
        result = asdict(self)
        if self.start_year is None:
            del result["start_year"]
        return result


def _text(value: str | None) -> str:
    return unicodedata.normalize("NFKC", (value or "").strip()).replace("\r", "")


def _compact(value: str | None) -> str:
    return re.sub(r"\s+", "", _text(value))


def _display(value: str | None) -> str:
    return re.sub(r"\s+", " ", _text(value)).strip()


def _scope(value: str) -> str:
    if "实践" in value:
        return "practice"
    if "通识" in value or "公共" in value:
        return "general"
    if "基础" in value:
        return "foundation"
    if "专业" in value:
        return "major"
    return "other"


def _nature(value: str) -> str:
    if any(word in value for word in ("选修", "限选", "任选", "选考")):
        return "elective"
    if "必修" in value:
        return "required"
    return "unknown"


def _credit(value: str) -> float | None:
    if not re.fullmatch(r"\d{1,2}(?:\.\d{1,2})?", value):
        return None
    result = float(value)
    return result if 0 <= result <= 80 else None


def _term(value: str) -> int | None:
    year_term = re.fullmatch(
        r"(?:第)?([一二三四五六1-6])(?:学年|年级)?[-./]?(?:第)?([12上下])(?:学期)?", value
    )
    if year_term:
        year, term = year_term.groups()
        year_number = int(year) if year.isdigit() else "一二三四五六".index(year) + 1
        return (year_number - 1) * 2 + (1 if term in ("1", "上") else 2)
    number = re.fullmatch(r"(?:第)?(1[0-2]|[1-9])(?:学期)?", value)
    return int(number[1]) if number else None


def _summary(rows, targets):
    for index, row in enumerate(rows):
        heading = [_compact(value) for value in row]
        if (
            not heading
            or heading[0] not in ("类别", "课程类别", "课程类型")
            or not {"必修", "选修"} <= set(heading)
        ):
            continue
        column = heading.index("选修")
        for entry in rows[index + 1 :]:
            if column >= len(entry):
                continue
            scope = _scope(_compact(entry[0]))
            credits = _credit(_compact(entry[column]))
            if scope != "other" and credits is not None:
                targets.setdefault(scope, credits)
        return


def _layout(table, rows):
    for index, row in enumerate(rows[:5]):
        columns = {
            key: (cell[0] + cell[2]) / 2
            for raw, cell in zip(row, table.rows[index].cells)
            if cell
            for key, labels in _HEADERS.items()
            if _compact(raw) in labels
        }
        if {"code", "name", "credits"} <= columns.keys():
            return columns
    return None


def _table_courses(table, rows, columns, context, page_number, plan):
    accepted = 0
    skipped = 0
    for row, coordinates in zip(rows, table.rows):
        cells = list(zip(row, coordinates.cells))
        fields = {
            key: next((_compact(value) for value, box in cells if box and box[0] <= x < box[2]), "")
            for key, x in columns.items()
        }
        code = fields["code"]
        if not _CODE.fullmatch(code):
            if re.fullmatch(r"[\w-]{4,22}", code) and any(char.isdigit() for char in code):
                skipped += 1
            # The plan puts module rules in a merged cell spanning the course columns.
            for value, box in cells:
                note = _display(value)
                spans_course = box and box[0] <= columns["code"] < columns["credits"] < box[2]
                if spans_course and 9 <= len(note) <= 450 and _NOTE.search(note):
                    rule = {"scope": _scope(context["category"]), "page": page_number, "text": note}
                    if rule not in plan.notes:
                        plan.notes.append(rule)
            continue
        if fields.get("category"):
            context.update(category=fields["category"], module="")
        if fields.get("nature"):
            new_nature = fields["nature"]
            if new_nature != context["nature"]:
                context["module"] = ""
            context["nature"] = new_nature
        if fields.get("module"):
            context["module"] = fields["module"]
        credits = _credit(fields["credits"])
        if not fields["name"] or credits is None:
            skipped += 1
            continue
        plan.courses.append(
            PlanCourse(
                code,
                fields["name"].rstrip("*★"),
                credits,
                _scope(context["category"]),
                _nature(context["nature"]),
                context["module"],
                _term(fields.get("term", "")),
                page_number,
            )
        )
        accepted += 1
    return accepted, skipped


def parse_curriculum_pdf(data: bytes) -> Plan:
    from app.services.curriculum_execution import ExecutionReader

    if len(data) > MAX_BYTES:
        raise CurriculumPdfError("PLAN_TOO_LARGE", "PDF 文件不能超过 10 MB")
    if not data.startswith(b"%PDF-"):
        raise CurriculumPdfError("PLAN_NOT_PDF", "请选择从教务系统保存的 PDF 文件")
    plan = Plan()
    execution = ExecutionReader(plan)
    columns = {}
    context = dict(category="", nature="", module="")
    last_course_page = 0
    skipped = 0
    has_text = False
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            if len(pdf.pages) > MAX_PAGES:
                raise CurriculumPdfError(
                    "PLAN_TOO_MANY_PAGES", "请导出本人专业的方案，或另存课程表页（最多 35 页）"
                )
            for page in pdf.pages:
                has_text |= bool(page.chars)
                if len(page.chars) > 25000 or len(page.edges) > 10000:
                    raise CurriculumPdfError(
                        "PLAN_TOO_COMPLEX", "页面内容过多，请将培养计划表的页面另存为 PDF 后重试"
                    )
                tables = page.find_tables()
                if not tables:
                    execution.read_page(page)
                for table in tables:
                    rows = table.extract()
                    header = _layout(table, rows)
                    if header:
                        if plan.start_year:
                            raise CurriculumPdfError(
                                "PLAN_MULTIPLE", "课程表混用了不同版式，请分别导出每份计划"
                            )
                        columns = header
                        above = (
                            page.crop((0, 0, page.width, table.bbox[1])) if table.bbox[1] else None
                        )
                        lines = (above.extract_text() or "").splitlines() if above else []
                        title = next(
                            (
                                text
                                for line in reversed(lines)
                                if _TITLE.fullmatch(text := _display(line))
                            ),
                            "",
                        )
                        if title and plan.title and title != plan.title:
                            raise CurriculumPdfError(
                                "PLAN_MULTIPLE",
                                "这份 PDF 包含多份培养计划，请仅保存本人专业的课程表",
                            )
                        plan.title = title or plan.title
                        if not last_course_page or page.page_number > last_course_page + 1:
                            context = dict(category="", nature="", module="")
                    elif not columns or page.page_number > last_course_page + 1:
                        _summary(rows, plan.targets)
                        continue
                    # Follow the column centers across page breaks. A merged module subcolumn
                    # can disappear on continuation pages, shifting numeric column indexes.
                    accepted, rejected = _table_courses(
                        table, rows, columns, context, page.page_number, plan
                    )
                    if accepted or header:
                        last_course_page = page.page_number
                        skipped += rejected
                    else:
                        _summary(rows, plan.targets)
                page.close()
                if len(plan.courses) > MAX_COURSES:
                    raise CurriculumPdfError(
                        "PLAN_TOO_MANY_COURSES", "请仅导入本人专业的一份培养计划"
                    )
            execution.finish(len(pdf.pages))
    except CurriculumPdfError:
        raise
    except Exception as exc:
        raise CurriculumPdfError(
            "PLAN_UNREADABLE", "这份 PDF 无法读取，请重新从教务系统导出"
        ) from exc
    if not plan.courses:
        message = (
            "未找到课程号、课程名称和学分，请导出包含课程明细的培养计划"
            if has_text
            else "此 PDF 没有文字，请从教务页面打印或导出文字版 PDF"
        )
        raise CurriculumPdfError("PLAN_NO_COURSES", message)
    if skipped:
        plan.warnings.append(f"有 {skipped} 行课程的名称或学分未能识别，请核对原 PDF。")
    return plan
