"""Synthetic course catalogues. Never commit a real school's attachment or student data."""

from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from openpyxl import Workbook

from app.services import preselection_sheet as sheet
from app.services.preselection_sheet import SheetError, parse_course_sheet

HEADER = ["课程号", "课程名称", "教学班", "上课时间", "上课地点"]
ROW = ["A001", "示例课程", "01", "星期一第1-2节{1-16周}", "模拟教室"]


def xlsx(*rows, customize=None):
    book = Workbook()
    for row in rows:
        book.active.append(row)
    if customize:
        customize(book)
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def test_multisheet_merged_cells_and_formatted_codes():
    def customize(book):
        page = book.active
        page.merge_cells("A1:E1")
        for column in "ABC":
            page.merge_cells(f"{column}3:{column}4")
        page["A3"].number_format = "00000"
        page["C3"].number_format = "000"
        second = book.create_sheet("选修课程")
        second.append(["课程名", "课程编号", "星期", "节次", "周次", "课程性质", "面向对象"])
        second.append(["另一门课", "001AA", 7, "1、2", "3-6", "人文", "全校"])
        book.create_sheet("说明页").append(["说明文字"])
        hidden = book.create_sheet("不公开")
        hidden.sheet_state = "hidden"
        hidden.append(HEADER)
        hidden.append(ROW)

    data = xlsx(
        ["2026—2027学年第二学期课程信息表（暂定）"],
        [*HEADER, "任课教师", "学分", "上课校区", "其他列"],
        [23, "示例课", 2, "周四（3-5节）1-9周（单）", "西楼", "示例教师", 1.5, "甲", "不收集"],
        [None, None, None, "2-10周(双) 星期四第03,04,05节", "东楼", "示例教师", 1.5, "甲"],
        customize=customize,
    )
    result, warnings = parse_course_sheet(data, "课程信息表.XLSX", expected_term="2026-2")
    assert len(result) == 2
    assert len(warnings) == 1 and "工作表" in warnings[0]
    first, second = result
    assert "不收集" not in str(result)
    assert first["code"] == "00023" and first["group"] == "002"
    assert first["credits"] == "1.5" and first["teacher"] == "示例教师"
    assert first["warning"] == ""
    assert first["slots"][0] == {
        "name": "示例课",
        "campus": "甲",
        "location": "西楼",
        "weekday": 3,
        "lesson_start": 3,
        "lesson_end": 5,
        "weeks": [1, 3, 5, 7, 9],
        "kind": "course",
    }
    assert first["slots"][1]["location"] == "东楼"
    assert first["slots"][1]["weeks"] == [2, 4, 6, 8, 10]
    assert second["category"] == "人文" and second["audience"] == "全校"
    assert second["slots"][0]["weekday"] == 6
    assert second["slots"][0]["weeks"] == [3, 4, 5, 6]


def test_official_selection_marker_and_teacher_location_labels():
    columns = [
        "学年",
        "学期",
        "课程代码",
        "课程名称",
        "教学班",
        "上课时间",
        "教学地点",
        "教师名称",
        "选课标记",
    ]
    row = ["2026-2027", 2, *ROW, "示例教师"]
    data = xlsx(columns, [*row, "可选"], [*row, "不可选"])
    rows, warnings = parse_course_sheet(data, "课表信息表.xlsx", expected_term="2026-2")
    assert len(rows) == 1 and "不可选" in warnings[0]
    assert rows[0]["teacher"] == "示例教师"
    assert rows[0]["slots"][0]["location"] == rows[0]["location"] == "模拟教室"


@pytest.mark.parametrize(
    ("year", "half", "flag", "message"),
    [
        ("2025-2026", 2, "可选", "学年"),
        ("2026-2027", 1, "可选", "学期"),
        ("2026-2027", 2, "未确认", "选课标记"),
        ("2026-2027", 2, "", "选课标记"),
    ],
)
def test_reject_wrong_or_uncertain_term_and_selection(year, half, flag, message):
    data = xlsx(
        [*HEADER, "学年", "学期", "选课标记"],
        [*ROW, "2026-2027", "第二学期", "可选"],
        [*ROW, year, half, flag],
    )
    with pytest.raises(SheetError, match=message):
        parse_course_sheet(data, "课表信息表.xlsx", expected_term="2026-2")


def test_published_capacity_is_optional_and_zero_is_not_missing():
    data = xlsx(
        [*HEADER, "教学班容量"],
        [*ROW, 0],
        ["002", *ROW[1:], "35"],
        ["003", *ROW[1:], ""],
    )
    rows, _ = parse_course_sheet(data, "课表信息表.xlsx")
    assert [r.get("capacity") for r in rows] == [0, 35, None]
    assert "capacity" not in rows[-1]
    with pytest.raises(SheetError, match="容量"):
        parse_course_sheet(xlsx([*HEADER, "教学班容量"], [*ROW, -1]), "课程.xlsx")


def test_xls_preserves_legacy_formats():
    xlwt = pytest.importorskip("xlwt")
    book = xlwt.Workbook()
    ws = book.add_sheet("课程信息表")
    for col, label in enumerate(HEADER):
        ws.write(0, col, label)
    ws.write(1, 0, 8, xlwt.easyxf(num_format_str="0000"))
    for col, val in enumerate(ROW[1:], 1):
        ws.write(1, col, val)
    output = BytesIO()
    book.save(output)
    result, warnings = parse_course_sheet(output.getvalue(), "开课表.xls")
    assert warnings == []
    assert result[0]["code"] == "0008"
    assert result[0]["slots"][0]["weeks"] == list(range(1, 17))


@pytest.mark.parametrize(
    ("actual", "weekday", "expected"),
    [
        ("周一第1,2节{第1-5周|单周}", 0, [1, 3, 5]),
        ("星期三(1-2节)1-5周(单),8-12周(双)", 2, [1, 3, 5, 8, 10, 12]),
        ("第1-7周 星期天 第1至2节", 6, list(range(1, 8))),
        ("周六第01节-第02节（2，3，5周）", 5, [2, 3, 5]),
        ("周二1-2节（1-6周（双））；", 1, [2, 4, 6]),
    ],
)
def test_explicit_time_formats(actual, weekday, expected):
    rows, warnings = parse_course_sheet(
        xlsx(HEADER, ["E", "课", "组", actual, "教室"]), "课程.xlsx"
    )
    assert not warnings
    slot = rows[0]["slots"][0]
    assert (slot["lesson_start"], slot["lesson_end"]) == (1, 2)
    assert slot["weekday"] == weekday
    assert slot["weeks"] == expected


def test_matching_two_time_and_location_fragments():
    data = xlsx(
        HEADER,
        ["01", "艺术", "甲", "周一1-2节1-8周；周二3-4节9-16周", "北楼\n南楼"],
        ["02", "外语", "丙", "周四1-2节1-8周；待排", "主楼"],
    )
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert [(s["weekday"], s["location"]) for s in rows[0]["slots"]] == [(0, "北楼"), (1, "南楼")]
    assert rows[1]["slots"] == [] and rows[1]["warning"]
    assert "待排" in rows[1]["time"] and "1 个教学班" in warnings[0]


def test_separate_period_ranges_keep_gaps_weeks_and_locations():
    first = "星期三第1-2,10-11节{1-16周}"
    second = "星期一第1-4,6-9节{5-8周};星期五第1-4，6-9节{5-8周|双周}"
    data = xlsx(
        HEADER,
        ["01", "示例甲", "A", first, "西楼"],
        ["02", "示例乙", "B", second, "北楼；南楼"],
    )
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert not warnings
    assert rows[0]["time"] == first and rows[1]["time"] == second
    assert [
        (s["weekday"], s["lesson_start"], s["lesson_end"], s["weeks"], s["location"])
        for row in rows
        for s in row["slots"]
    ] == [
        (2, 1, 2, list(range(1, 17)), "西楼"),
        (2, 10, 11, list(range(1, 17)), "西楼"),
        (0, 1, 4, [5, 6, 7, 8], "北楼"),
        (0, 6, 9, [5, 6, 7, 8], "北楼"),
        (4, 1, 4, [6, 8], "南楼"),
        (4, 6, 9, [6, 8], "南楼"),
    ]


def test_separate_period_ranges_enforce_slot_limit(monkeypatch):
    raw = "星期一第1-4,6-9节{5-8周};星期五第1-4,6-9节{5-8周}"
    data = xlsx(HEADER, [*ROW[:3], raw, "教室"])
    monkeypatch.setattr(sheet, "_MAX_SLOTS", 4)
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert not warnings and len(rows[0]["slots"]) == 4
    monkeypatch.setattr(sheet, "_MAX_SLOTS", 3)
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert warnings and rows[0]["slots"] == [] and rows[0]["time"] == raw


def test_distinct_teachers_and_groups_not_fused():
    data = xlsx(
        [*HEADER, "教师"],
        [*ROW, "甲"],
        [*ROW, "甲"],
        [*ROW, "乙"],
        [*ROW[:2], "", ROW[3], ROW[4], "甲"],
        [*ROW[:2], "", "周二第1-2节{1-16周}", ROW[4], "甲"],
        ["B002", "", "02", ROW[3], "北楼", "丙"],
    )
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert len(rows) == 4
    assert all(len(row["slots"]) == 1 for row in rows)
    assert any("缺少课程名称" in w for w in warnings)


def test_repeated_headings_and_duplicate_multiline_rows():
    row = ["C", "课程", "01", "周三1-2节1-2周；周五3-4节3-4周", "西楼；东楼"]
    rows, warnings = parse_course_sheet(xlsx(HEADER, row, HEADER, row), "课程.xlsx")
    assert len(rows) == 1 and not warnings
    assert rows[0]["time"] == row[3] and rows[0]["location"] == row[4]
    assert len(rows[0]["slots"]) == 2


def test_class_code_preferred_over_shared_display_name():
    data = xlsx(
        [*HEADER, "教学班号"],
        [*ROW, "001"],
        [*ROW, "002"],
    )
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert [row["group"] for row in rows] == ["001", "002"]
    assert not warnings


def test_split_labels_and_malformed_week_range():
    data = xlsx(
        ["课 程 名 称", "上课星期", "起始节次", "结束节次", "上课周次"],
        ["A", "五", 3, 6, "1—16周（双）"],
        ["B", "二", 3, 2, "1-16"],
        ["C", "天", 3, 4, "1-8,16-54"],
    )
    rows, warnings = parse_course_sheet(data, "课程.xlsx")
    assert "2 个教学班" in warnings[0]
    assert rows[0]["slots"][0]["weeks"] == list(range(2, 17, 2))
    assert rows[0]["slots"][0]["weekday"] == 4
    assert rows[0]["slots"][0]["lesson_end"] == 6
    assert rows[1]["slots"] == [] and rows[2]["slots"] == []
    assert "16-54" in rows[2]["time"]


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "待定",
        "实践周",
        "周一1-2节",
        "周日1-8周",
        "周一1-25节1-16周",
        "周一第111-12节1-16周",
        "周三第2-4节(1-8,15-16,54周)",
        "周一第1,4节1-8周",
        "星期三第1-2,2-4节{1-8周}",
        "星期三第10-11,1-2节{1-8周}",
        "星期三第1-2,9-7节{1-8周}",
        "星期三第1-2,24-25节{1-8周}",
        "星期三第1-2,10节{1-8周}",
        "星期一第1-2,6-9节{1-8周};星期五第1-4,3-5节{5-8周}",
        "周一第1-2节1-8周(部分周次有调整)",
    ],
)
def test_missing_time_kept_out_of_grid(raw):
    rows, warnings = parse_course_sheet(xlsx(HEADER, [*ROW[:3], raw, ""]), "课程.xlsx")
    assert rows[0]["time"] == raw and rows[0]["warning"]
    assert rows[0]["slots"] == [] and warnings


def test_term_source_check():
    data = xlsx(["2026-2027学年第2学期课程信息表"], HEADER, ROW)
    with pytest.raises(SheetError, match="学期"):
        parse_course_sheet(data, "课程.xlsx", expected_term="2026-1")
    with pytest.raises(SheetError, match="学期"):
        parse_course_sheet(data, "2025/2026学年第一学期课程信息表.xlsx", expected_term="2026-2")


@pytest.mark.parametrize(
    "rows",
    [
        [["学号", *HEADER], ["不返回示例学号", *ROW]],
        [["姓名", *HEADER], ["不返回示例姓名", *ROW]],
        [["学生姓名", "课程名称", "成绩"], ["不返回示例姓名", "课", "示例"]],
        [HEADER, ROW, ["学号", "姓名"], ["不返回示例学号", "不返回示例姓名"]],
        [["选课记录表"], HEADER, ROW],
        [["课程名称", "课程代码", "学分"], ["个人学习记录", "E200", 2]],
        [HEADER],
        [HEADER, ["001", "=1+1", "02", ROW[3], "示例教室"]],
    ],
)
def test_reject_unusable_or_personal_attachments(rows):
    with pytest.raises(SheetError) as error:
        parse_course_sheet(xlsx(*rows), "附件.xlsx")
    assert not any(word in str(error.value) for word in ("不返回", "个人学习记录", "=1+1"))


def test_reject_bad_formats_and_limits(monkeypatch):
    data = xlsx(HEADER, ROW)
    for value, name in (
        (b"corrupt", "a.xls"),
        (b"<html>login</html>", "a.xlsx"),
        (data, "a.xlsm"),
        (b"", "a.xlsx"),
    ):
        with pytest.raises(SheetError):
            parse_course_sheet(value, name)
    compressed = BytesIO()
    with ZipFile(compressed, "w", ZIP_DEFLATED) as archive:
        archive.writestr("xl/data.xml", b"x" * 8192)
    monkeypatch.setattr(sheet, "_MAX_EXPANDED", 4096)
    with pytest.raises(SheetError, match="过大"):
        parse_course_sheet(compressed.getvalue(), "a.xlsx")
    monkeypatch.setattr(sheet, "MAX_SHEET_BYTES", len(data) - 1)
    with pytest.raises(SheetError, match="12 MB"):
        parse_course_sheet(data, "a.xlsx")


def test_reject_sparse_and_large_catalogue(monkeypatch):
    sparse = xlsx(HEADER, ROW, customize=lambda b: b.active.cell(1_048_576, 1, "异常值"))
    with pytest.raises(SheetError, match="行列过多"):
        parse_course_sheet(sparse, "a.xlsx")
    monkeypatch.setattr(sheet, "MAX_COURSES", 1)
    with pytest.raises(SheetError, match="教学班数量"):
        parse_course_sheet(xlsx(HEADER, ROW, ["E", *ROW[1:]]), "a.xlsx")
    monkeypatch.setattr(sheet, "_MAX_CHARS", 24)
    with pytest.raises(SheetError, match="内容过多"):
        parse_course_sheet(xlsx(HEADER, ROW), "a.xlsx")
