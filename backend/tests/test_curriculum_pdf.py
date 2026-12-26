"""Curriculum columns, continuation pages and private preview response."""

from contextlib import nullcontext
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user
from app.api.v1.endpoints.curriculum import router
from app.services import curriculum_pdf


class Table:
    def __init__(self, rows, positions, merged=None):
        self.data = rows
        self.bbox = (0, 50, 800, 400)
        self.rows = []
        for index, row in enumerate(rows):
            cells = [
                (left, 50 + index * 10, right, 60 + index * 10) if value is not None else None
                for (left, right), value in zip(positions, row)
            ]
            if merged and index == merged[0]:
                cells[merged[1]] = (*merged[2],)
            self.rows.append(SimpleNamespace(cells=cells))

    def extract(self):
        return self.data


def page(number, table, heading=""):
    return SimpleNamespace(
        page_number=number,
        chars=[{}],
        edges=[],
        width=800,
        find_tables=lambda: [table],
        close=lambda: None,
        crop=lambda *_: SimpleNamespace(extract_text=lambda: heading),
    )


def test_curriculum_preview_preserves_leading_zeroes_cross_page_and_module_rule(monkeypatch):
    summary = Table(
        [["类别", "必修", "选修", "合计"], ["专业教育", "4", "3", "7"]],
        [(0, 80), (80, 120), (120, 150), (150, 200)],
    )
    positions = [
        (0, 80),
        (80, 160),
        (160, 210),
        (210, 240),
        (240, 310),
        (310, 500),
        (500, 580),
        (580, 640),
    ]
    first = Table(
        [
            [
                "课程类别",
                "课程性质",
                "方向、模块、组名",
                None,
                "课程号",
                "课程名称",
                "建议学年学期",
                "学分",
            ],
            ["学科基础课", "必修课", "", None, "00101", "学科基础", "一1", "2"],
            ["专业课", None, "", None, "00102", "专业基础", "一2", "2"],
        ],
        positions,
    )
    continuation = Table(
        [
            ["", "", "", "00103", "进阶课程", "二1", "2"],
            [None, "选修", "数字方向", "00400", "课程设计", "二2", "1.5"],
            [None, None, "方向二选一，在所选方向修满3学分。", None, None, None, None],
        ],
        positions[:2] + [(160, 240)] + positions[4:],
        merged=(2, 2, (160, 70, 640, 80)),
    )
    pdf = SimpleNamespace(
        pages=[
            page(1, summary),
            page(2, first, "2024级测试专业教学计划表"),
            page(3, continuation),
        ]
    )
    monkeypatch.setattr(curriculum_pdf.pdfplumber, "open", lambda *_: nullcontext(pdf))

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="student")
    with TestClient(app) as client:
        response = client.post(
            "/educlient/curriculum-preview", files={"file": ("plan.pdf", b"%PDF-test")}
        )
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
        plan = response.json()["data"]
        assert plan["title"] == "2024级测试专业教学计划表"
        assert "start_year" not in plan
        assert plan["targets"] == {"major": 3}
        assert [
            (row["code"], row["nature"], row["term"], row["page"]) for row in plan["courses"]
        ] == [
            ("00101", "required", 1, 2),
            ("00102", "required", 2, 2),
            ("00103", "required", 3, 3),
            ("00400", "elective", 4, 3),
        ]
        assert plan["notes"][0]["scope"] == "major"
        invalid = client.post(
            "/educlient/curriculum-preview", files={"file": ("bad.pdf", b"invalid")}
        )
        assert invalid.status_code == 422
        assert invalid.json()["detail"]["code"] == "PLAN_NOT_PDF"


TITLE = "2030级示例专业执行计划"
HEADER = "课程号 课 程 名 称 学分 建议修读学年 学期 考试方式 课程性质 课程类别"
ROW = "00012 示例课程 1.5 2030-2031 1 笔试 必修课 通识课"


def unruled(number, *lines):
    """Synthetic pdfplumber lines. A tuple supplies an indented continuation."""
    data = []
    for item in lines:
        left, text = item if isinstance(item, tuple) else (40, item)
        chars = [{"text": ch, "x0": left + 12 * i} for i, ch in enumerate(text.replace(" ", ""))]
        data.append({"text": text, "x0": left, "x1": left + 12 * len(chars), "chars": chars})
    return SimpleNamespace(
        page_number=number,
        chars=[c for line in data for c in line["chars"]],
        edges=[],
        find_tables=lambda: [],
        extract_text_lines=lambda **_: data,
        close=lambda: None,
    )


def parse_pages(monkeypatch, *pages):
    pdf = SimpleNamespace(pages=pages)
    monkeypatch.setattr(curriculum_pdf.pdfplumber, "open", lambda *_: nullcontext(pdf))
    return curriculum_pdf.parse_curriculum_pdf(b"%PDF-test").to_dict()


def test_execution_handles_continuation_pages_wrapped_names_and_group_requirements(monkeypatch):
    result = parse_pages(
        monkeypatch,
        unruled(
            1,
            "2030 级示例专业执行计划",
            "计划学制 3 年",
            "课程设置与学分分布",
            "1.通识课 6 学分",
            "(1)必修课 1.5 学分",
            HEADER,
            ROW,
            (76, "导论"),
            (76, "Some Course"),
            "(2)外语拓展课 1 学分",
            "要求修读外语拓展课至少1学分。",
            "(3)选修课 3.5 学分",
            "要求修读通识选修课3.5学分，",
            "至少选择2个模块。",
            "至少选择2个模块。",
            "2.学科(专业)基础课 3 学分",
            "(1)必修课 3 学分",
            HEADER,
            (410, "学科(专"),
            "A0123 学科概论 2 2030-2031 2 必修课 业)基础",
            (410, "课"),
        ),
        unruled(
            2,
            "A0124 数字基础 1 2031-2032 1 必修课 业)基础",
            "3.专业课 3 学分",
            "(1)选修课 3 学分",
            "B)中英二选一(1)",
            HEADER,
            "P1234 技术概论* 3.0 2032-2033 2 选修课 专业课",
            "P1235 技术概论 3.0 2032-2033 2 选修课 通识课",
            "两门课中选择一门修读。",
        ),
    )
    assert (result["title"], result["start_year"]) == (TITLE, 2030)
    assert result["targets"] == {"general": 3.5, "foundation": 0, "major": 3}
    rows = result["courses"]
    assert [(r["code"], r["term"], r["credits"], r["page"]) for r in rows] == [
        ("00012", 1, 1.5, 1),
        ("A0123", 2, 2, 1),
        ("A0124", 3, 1, 2),
        ("P1234", 6, 3, 2),
        ("P1235", 6, 3, 2),
    ]
    assert rows[0]["name"] == "示例课程导论"
    assert rows[1]["scope"] == rows[2]["scope"] == "foundation"
    assert rows[3]["name"] == "技术概论" and rows[3]["module"] == "中英二选一(1)"
    assert rows[4]["scope"] == "general" and "类别" in result["warnings"][0]
    notes = [n["text"] for n in result["notes"]]
    assert "要求修读外语拓展课至少1学分。" in notes
    assert sum("至少选择2个模块" in n for n in notes) == 1
    assert "两门课中选择一门修读。" in notes


def test_execution_preserves_shared_modules_without_requiring_every_track(monkeypatch):
    shared = "D0004 综合训练 2 2033-2034 2 实践选修"
    plan = parse_pages(
        monkeypatch,
        unruled(1, TITLE, "计划学制4年"),
        unruled(
            2,
            "1.实践教学环节 7 学分",
            "(1)实践必修 5 学分",
            "1)非模块课 2 学分",
            HEADER,
            "D0001 通用训练 2 2030-2031 1 实践必修",
            "2)模块课 3 学分",
            "A)理论研究 3 学分",
            HEADER,
            "D0002 研究方法 3 2033-2034 1 实践必修",
            "B)工程应用 3 学分",
            HEADER,
            "D0003 应用方法 3 2033-2034 1 实践必修",
            "(2)实践选修 2 学分",
            "1)理论研究 2 学分",
            HEADER,
            shared,
        ),
        unruled(3, "2)工程应用 2 学分", HEADER, shared, "辅修课程", HEADER),
    )
    assert plan["targets"] == {"practice": 2}
    assert [(r["nature"], r["module"]) for r in plan["courses"]] == [
        ("required", ""),
        ("unknown", "理论研究"),
        ("unknown", "工程应用"),
        ("elective", "理论研究 / 工程应用"),
    ]
    assert plan["courses"][-1]["term"] == 8
    assert any("方向" in msg for msg in plan["warnings"])


@pytest.mark.parametrize(
    ("second_page", "reason"),
    [
        ([], "PLAN_INCOMPLETE"),
        (["无法辨认的课程区域"], "PLAN_INCOMPLETE"),
        ([ROW.replace("1.5", "未给出"), ROW], "PLAN_INCOMPLETE"),
        ([ROW.replace("2030-2031", "2030-2032")], "PLAN_INCOMPLETE"),
        ([ROW.replace("2030-2031", "2034-2035")], "PLAN_INCOMPLETE"),
        ([ROW.replace("1.5", "3")], "PLAN_CONFLICT"),
        (["2030另一专业执行计划", HEADER, ROW], "PLAN_MULTIPLE"),
    ],
)
def test_execution_does_not_silently_drop_or_mix_rows(monkeypatch, second_page, reason):
    with pytest.raises(curriculum_pdf.CurriculumPdfError) as exc:
        parse_pages(
            monkeypatch,
            unruled(1, TITLE, "计划学制4年", HEADER, ROW),
            unruled(2, *second_page),
        )
    assert exc.value.code == reason


def test_execution_rejects_mixed_table_and_unruled_plans(monkeypatch):
    table = Table(
        [["课程号", "课程名称", "学分"], ["A0001", "示例课", "2"]],
        [(0, 30), (30, 80), (80, 110)],
    )
    with pytest.raises(curriculum_pdf.CurriculumPdfError) as exc:
        parse_pages(monkeypatch, page(1, table), unruled(2, TITLE, HEADER, ROW))
    assert exc.value.code == "PLAN_MULTIPLE"
