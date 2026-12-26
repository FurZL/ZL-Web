"""Read ZSTU text-only execution plans. Section and column labels survive page breaks."""

from __future__ import annotations

import re
from dataclasses import replace

from app.services.curriculum_pdf import (
    _CODE,
    MAX_COURSES,
    CurriculumPdfError,
    Plan,
    PlanCourse,
    _compact,
    _credit,
    _display,
    _nature,
    _scope,
)

_TITLE = re.compile(r"(20\d\d)级?.{1,80}执行计划(?:表)?")
_HEADER = re.compile(r"课程(?:号|代码|编号)课程名称学分建议修读学年学期.*课程性质")
_YEAR = r"(20\d\d)\s*[-—–~/至]\s*(20\d\d)"
_COURSE = re.compile(rf"([\w-]+) (.+?) ([0-9.]+) {_YEAR} ([12]) (.+)")
_SECTION = re.compile(r"\d{1,2}[.、](.+?)(\d{1,3}(?:\.\d+)?)学分")
_GROUP = re.compile(r"\(\d+\)(.+?)(\d{1,3}(?:\.\d+)?)学分(?:\d+门)?")
_MODULE = re.compile(r"([A-Z]|\d{1,2})\)(.+)")
_RULE = re.compile(r"要求修读|要求在|至少|免修|选择一门|二选一|全英文|限选")


def _incomplete(page: int) -> CurriculumPdfError:
    return CurriculumPdfError(
        "PLAN_INCOMPLETE", f"第 {page} 页执行计划的课程或学期不完整，请核对并重新导出文字版 PDF"
    )


class ExecutionReader:
    def __init__(self, plan: Plan):
        self.plan = plan
        self.title = ""
        self.years = 6
        self.page = 0
        self.scope = "other"
        self.section_credits = None
        self.nature = "unknown"
        self.module = ""
        self.track = False
        self.name_column = None
        self.seen = {}
        self.count = 0
        self.distribution = False

    def _note(self, text: str) -> None:
        if 0 < len(text) <= 450 and not any(
            n["page"] == self.page and n["scope"] == self.scope and text in n["text"]
            for n in self.plan.notes
        ):
            self.plan.notes.append({"scope": self.scope, "page": self.page, "text": text})

    def _heading(self, text: str) -> bool:
        if text == "课程设置与学分分布":
            if self.distribution:
                raise CurriculumPdfError("PLAN_MULTIPLE", "请仅导入一个专业的一份执行计划")
            self.distribution = True
            return True
        if section := _SECTION.fullmatch(text):
            self.scope = _scope(section[1])
            self.section_credits = float(section[2])
            self.nature, self.module, self.track = "unknown", "", False
            return True
        if group := _GROUP.fullmatch(text):
            self.nature, self.module, self.track = _nature(group[1]), "", False
            credits = float(group[2])
            if self.nature == "elective":
                old = self.plan.targets.setdefault(self.scope, credits)
                if old != credits:
                    raise _incomplete(self.page)
            elif self.nature == "required" and credits == self.section_credits:
                self.plan.targets.setdefault(self.scope, 0)
            else:
                self._note(text)
            return True
        if module := _MODULE.fullmatch(text):
            name = re.sub(r"(?:\d+(?:\.\d+)?学分)?(?:\d+门)?$", "", module[2])
            if module[1].isdigit():
                self.track = name in ("模块课", "方向课", "方向模块")
            self.module = "" if name in ("模块课", "非模块课", "其他") else name
            if ("学分" in text or "门" in text) and name != "其他":
                self._note(text)
            return True
        return False

    def _add(self, match, name: str) -> None:
        code, _, value, year, end, half, tail = match.groups()
        credits = _credit(value)
        term = (int(year) - self.plan.start_year) * 2 + int(half)
        nature = _nature(tail)
        if (
            not _CODE.fullmatch(code)
            or not name
            or credits is None
            or int(end) != int(year) + 1
            or not 1 <= term <= self.years * 2
            or nature == "unknown"
            or (self.nature != "unknown" and nature != self.nature)
        ):
            raise _incomplete(self.page)
        scope = _scope(tail)
        if scope == "other":
            scope = self.scope
        elif self.scope not in ("other", scope):
            self.plan.warnings.append(
                f"第 {self.page} 页课程 {code} 的类别与章节不一致，已按类别栏记录，请核对学分归属。"
            )
        conditional = self.track or re.search(r"方向|[二三四\d]选[一二\d]", self.module)
        if nature == "required" and self.module and conditional:
            nature = "unknown"
            warning = "方向模块中的必修课只适用于所选方向，已标为待核对，请勿同时计入各方向。"
            if warning not in self.plan.warnings:
                self.plan.warnings.append(warning)
        self.count += 1
        if self.count > MAX_COURSES:
            raise CurriculumPdfError("PLAN_TOO_MANY_COURSES", "请仅导入本人专业的一份培养计划")
        course = PlanCourse(code, name, credits, scope, nature, self.module, term, self.page)
        key = code.casefold()
        if key in self.seen:
            index = self.seen[key]
            previous = self.plan.courses[index]
            if replace(course, page=previous.page, module=previous.module) != previous:
                raise CurriculumPdfError(
                    "PLAN_CONFLICT", f"第 {self.page} 页有同课号但信息不同的课程，请核对原件"
                )
            modules = previous.module.split(" / ")
            if self.module and self.module not in modules:
                self.plan.courses[index] = replace(
                    previous, module=" / ".join(filter(None, [*modules, self.module]))
                )
        else:
            self.seen[key] = len(self.plan.courses)
            self.plan.courses.append(course)

    def read_page(self, page) -> None:
        if not page.chars:
            return
        lines = page.extract_text_lines(x_tolerance=1, y_tolerance=3)
        texts = [_compact(line["text"]) for line in lines]
        for text in texts:
            if _TITLE.fullmatch(text):
                if self.title and self.title != text:
                    raise CurriculumPdfError("PLAN_MULTIPLE", "请仅导入一个专业的一份执行计划")
                self.title = text
        if not self.title:
            return
        if not self.plan.start_year:
            if duration := re.search(r"计划学制(\d+)年", "".join(texts)):
                if not re.fullmatch("[1-6]", duration[1]):
                    raise _incomplete(page.page_number)
                self.years = int(duration[1])
            if not any(_HEADER.match(text) for text in texts):
                # Some exports place the plan title and duration on a separate cover.
                if page.page_number == 1 and not any(re.search(_YEAR, t) for t in texts):
                    self.page = 1
                return
            if self.plan.courses:
                raise CurriculumPdfError("PLAN_MULTIPLE", "请分别导入不同的培养计划")
            self.plan.title = self.title
            self.plan.start_year = int(self.title[:4])
        if page.page_number != self.page + 1:
            raise _incomplete(self.page + 1)
        self.page = page.page_number
        before = self.count
        consumed = -1
        for i, text in enumerate(texts):
            if i <= consumed or text == self.title:
                continue
            if _HEADER.match(text):
                chars = [c for c in lines[i]["chars"] if c["text"].strip()]
                self.name_column = (
                    chars[text.index("课程名称")]["x0"],
                    chars[text.index("学分")]["x0"],
                )
                continue
            raw = _display(lines[i]["text"])
            if match := _COURSE.fullmatch(raw):
                if not self.name_column:
                    raise _incomplete(self.page)
                name = _compact(match[2])
                # 仅拼接同一名称栏内的中文续行。英文译名和最右侧的跨行类别单独排版。
                left, right = self.name_column
                for j, next_line in enumerate(lines[i + 1 : i + 4], i + 1):
                    extra = _compact(next_line["text"])
                    if (
                        abs(next_line["x0"] - left) > 3
                        or next_line["x1"] > right
                        or not re.search(r"[\u4e00-\u9fff]", extra)
                    ):
                        break
                    name += extra
                    consumed = j
                self._add(match, name.rstrip("*★"))
                continue
            if self._heading(text):
                continue
            if _CODE.fullmatch(raw.partition(" ")[0]) or re.search(_YEAR + r"\s+\d", raw):
                raise _incomplete(self.page)
            if _RULE.search(text):
                for j in range(i + 1, min(i + 4, len(texts))):
                    following = texts[j]
                    if (
                        text.endswith("。")
                        or not re.match(r"^[\u4e00-\u9fff“]", following)
                        or _HEADER.match(following)
                        or re.search(_YEAR, following)
                        or following.startswith("见课程组")
                    ):
                        break
                    text += following
                    consumed = j
                self._note(text)
        if self.count == before:
            raise _incomplete(self.page)

    def finish(self, total: int) -> None:
        if self.plan.start_year and self.page != total:
            raise _incomplete(self.page + 1)
