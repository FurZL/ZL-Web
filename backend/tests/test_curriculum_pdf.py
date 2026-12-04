"""Curriculum columns, continuation pages and private preview response."""

from types import SimpleNamespace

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
    from contextlib import nullcontext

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
