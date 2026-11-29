"""课表解析器测试（ICS / TXT / PDF 占位）。"""

import pytest

from app.services.schedule import (
    ScheduleParseError,
    parse_ics,
    parse_schedule,
    parse_txt,
)
from app.services.schedule_text_import import parse_text_schedule


def test_parse_ics():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:高等数学
LOCATION:2-N130
DTSTART:20260907T080000Z
DTEND:20260907T100000Z
RRULE:FREQ=WEEKLY;COUNT=16
END:VEVENT
END:VCALENDAR
""".encode("utf-8")
    slots = parse_ics(ics)
    assert len(slots) == 1
    assert slots[0].name == "高等数学"
    assert slots[0].location == "2-N130"
    assert slots[0].weekday == 0  # 周一
    assert slots[0].weeks == list(range(1, 17))


def test_parse_ics_keeps_lessons_after_default_twelve():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:晚课
DTSTART:20260907T190000Z
DTEND:20260907T200000Z
END:VEVENT
END:VCALENDAR
""".encode("utf-8")
    slots = parse_ics(ics)
    assert slots[0].lesson_start == 13
    assert slots[0].lesson_end == 14


def test_parse_txt_zjut():
    txt = "周一\t高等数学★ (3-5节)1-11周/校区:下沙校区/场地:2-N130/教师:xxx\n".encode("utf-8")
    slots = parse_txt(txt)
    assert len(slots) == 1
    assert slots[0].name == "高等数学"
    assert slots[0].lesson_start == 3
    assert slots[0].lesson_end == 5
    assert slots[0].location == "2-N130"


def test_parse_schedule_pdf_placeholder():
    with pytest.raises(ScheduleParseError) as excinfo:
        parse_schedule(b"%PDF-fake", "schedule.pdf")
    assert excinfo.value.code == "PDF_UNSUPPORTED"


def test_parse_schedule_dispatches_by_extension():
    ics = "BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:A\nDTSTART:20260907T080000Z\nDTEND:20260907T090000Z\nEND:VEVENT\nEND:VCALENDAR".encode(
        "utf-8"
    )
    result = parse_schedule(ics, "class.ics")
    assert result["format"] == "ics"
    assert len(result["slots"]) == 1


def test_parse_html_timetable_grid():
    data = """
    <html><head><title>2026-2027 课表</title></head><body>
    <table>
      <tr><th>节次</th><th>周一</th><th>周二</th><th>周三</th></tr>
      <tr><td>第1节</td><td rowspan="2">高等数学<br>1-16周<br>2-N130</td><td></td><td></td></tr>
      <tr><td>第2节</td><td></td><td></td></tr>
      <tr><td>第3节</td><td></td><td>大学英语<br>1-8周<br>3-S201</td><td></td></tr>
    </table></body></html>
    """.encode()
    result = parse_text_schedule(data, "timetable.html")
    assert result.format == "html"
    assert result.suggested_name == "2026-2027 课表"
    assert [
        (slot.name, slot.weekday, slot.lesson_start, slot.lesson_end) for slot in result.slots
    ] == [
        ("高等数学", 0, 1, 2),
        ("大学英语", 1, 3, 3),
    ]
    assert result.slots[0].weeks == list(range(1, 17))
    assert result.slots[0].location == "2-N130"


def test_parse_csv_timetable_with_aliases():
    data = (
        "课程名称,星期,开始节次,结束节次,周次,地点\n"
        "高等数学,周一,1,2,1-16周,2-N130\n"
        "大学英语,星期二,3,4,1-8周,3-S201\n"
    ).encode()
    result = parse_text_schedule(data, "2026-2027-1课表.csv")
    assert result.format == "csv"
    assert result.suggested_name == "2026-2027-1课表"
    assert [
        (slot.name, slot.weekday, slot.lesson_start, slot.lesson_end) for slot in result.slots
    ] == [
        ("高等数学", 0, 1, 2),
        ("大学英语", 1, 3, 4),
    ]
    assert result.slots[1].weeks == list(range(1, 9))


def test_text_import_rejects_unknown_format():
    with pytest.raises(ScheduleParseError) as error:
        parse_text_schedule(b"x", "timetable.txt")
    assert error.value.code == "TEXT_FORMAT_UNSUPPORTED"
