"""课表解析器测试（ICS/TXT 解析、HTML/CSV 预览及 PDF 路由分流）。"""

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
""".encode()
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
DTSTART:20260907T190000
DTEND:20260907T200000
END:VEVENT
END:VCALENDAR
""".encode()
    slots = parse_ics(ics)
    assert slots[0].lesson_start == 13
    assert slots[0].lesson_end == 14


def test_parse_txt_zjut():
    txt = "周一\t高等数学★ (3-5节)1-11周/校区:下沙校区/场地:2-N130/教师:xxx\n".encode()
    slots = parse_txt(txt)
    assert len(slots) == 1
    assert slots[0].name == "高等数学"
    assert slots[0].lesson_start == 3
    assert slots[0].lesson_end == 5
    assert slots[0].location == "2-N130"


def test_parse_schedule_pdf_requires_preview_endpoint():
    with pytest.raises(ScheduleParseError) as excinfo:
        parse_schedule(b"%PDF-fake", "schedule.pdf")
    assert excinfo.value.code == "PDF_UNSUPPORTED"


def test_parse_schedule_dispatches_by_extension():
    ics = (
        b"BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:A\n"
        b"DTSTART:20260907T080000Z\nDTEND:20260907T090000Z\nEND:VEVENT\nEND:VCALENDAR"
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


def test_file_imports_keep_each_ranges_odd_even_weeks():
    weeks = "1-8周（单），10-14周（双周），第17周"
    expected = [1, 3, 5, 7, 10, 12, 14, 17]
    txt = f"周一 物理实验★ (1-2节){weeks}/场地:2-N130"
    csv = f"课程名称,星期,开始节次,周次\n物理实验,周一,1,{weeks}"
    html = f"""<html><body><table>
      <tr><th>节次</th><th>周一</th><th>周二</th><th>周三</th></tr>
      <tr><td>第1节</td><td>物理实验<br>{weeks}</td><td></td><td></td></tr>
    </table></body></html>"""
    assert parse_txt(txt.encode())[0].weeks == expected
    for name, data in [("表.csv", csv), ("表.html", html)]:
        assert parse_text_schedule(data.encode(), name).slots[0].weeks == expected


def test_text_import_rejects_unknown_format():
    with pytest.raises(ScheduleParseError) as error:
        parse_text_schedule(b"x", "timetable.txt")
    assert error.value.code == "TEXT_FORMAT_UNSUPPORTED"


def test_parse_ics_utc_converts_to_beijing():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:UTC 课程
DTSTART:20260907T080000Z
DTEND:20260907T100000Z
END:VEVENT
END:VCALENDAR
""".encode()
    slots = parse_ics(ics)
    assert slots[0].weekday == 0
    assert slots[0].lesson_start == 9
    assert slots[0].lesson_end == 11


def test_parse_ics_until_interval_and_count_cap():
    until = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:UNTIL 课程
DTSTART:20260907T080000
DTEND:20260907T094000
RRULE:FREQ=WEEKLY;UNTIL=20261005T000000
END:VEVENT
END:VCALENDAR
""".encode()
    assert parse_ics(until)[0].weeks == [1, 2, 3, 4, 5]

    interval = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:隔周课程
DTSTART:20260907T080000
DTEND:20260907T094000
RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3
END:VEVENT
END:VCALENDAR
""".encode()
    assert parse_ics(interval)[0].weeks == [1, 3, 5]

    capped = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:过长课程
DTSTART:20260907T080000
DTEND:20260907T094000
RRULE:FREQ=WEEKLY;COUNT=100
END:VEVENT
END:VCALENDAR
""".encode()
    assert parse_ics(capped)[0].weeks == list(range(1, 54))


def test_parse_ics_all_day_event():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:全天安排
DTSTART;VALUE=DATE:20260907
END:VEVENT
END:VCALENDAR
""".encode()
    slot = parse_ics(ics)[0]
    assert slot.weekday == 0
    assert slot.lesson_start == 1
    assert slot.lesson_end == 1
    assert slot.weeks == [1]


def test_parse_ics_rejects_empty_and_events_without_course_time():
    with pytest.raises(ScheduleParseError) as empty:
        parse_ics(b"")
    assert empty.value.code == "ICS_EMPTY"

    no_event = b"BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR"
    with pytest.raises(ScheduleParseError) as event:
        parse_ics(no_event)
    assert event.value.code == "ICS_NO_EVENT"

    missing_start = """BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:没有开始时间
END:VEVENT
END:VCALENDAR""".encode()
    with pytest.raises(ScheduleParseError) as course:
        parse_ics(missing_start)
    assert course.value.code == "ICS_NO_COURSE"


def test_parse_ics_skips_bad_event_but_keeps_valid_one():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:无时间事件
END:VEVENT
BEGIN:VEVENT
SUMMARY:有效课程
DTSTART:20260907T080000
DTEND:20260907T094000
END:VEVENT
END:VCALENDAR
""".encode()
    slots = parse_ics(ics)
    assert [slot.name for slot in slots] == ["有效课程"]


def test_parse_ics_merges_weekly_single_events():
    events = []
    dates = ["20260907", "20260914", "20260921", "20260928", "20261005", "20261012"]
    for day in dates:
        events.append(
            f"""BEGIN:VEVENT
SUMMARY:线性代数
LOCATION:2-N130
DTSTART:{day}T080000
DTEND:{day}T094000
END:VEVENT"""
        )
    ics = "BEGIN:VCALENDAR\nVERSION:2.0\n" + "\n".join(events) + "\nEND:VCALENDAR"
    slots = parse_ics(ics.encode())
    assert len(slots) == 1
    assert slots[0].name == "线性代数"
    assert slots[0].weeks == [1, 2, 3, 4, 5, 6]


def test_parse_ics_merges_single_occurrence_duplicates():
    event = """BEGIN:VEVENT
SUMMARY:微积分
LOCATION:3-S201
DTSTART:20260907T101000
DTEND:20260907T105500
END:VEVENT"""
    ics = "BEGIN:VCALENDAR\nVERSION:2.0\n" + event + "\n" + event + "\nEND:VCALENDAR"
    slots = parse_ics(ics.encode())
    assert len(slots) == 1
    assert slots[0].weeks == [1]


def test_parse_ics_merges_location_variants_for_same_course_time():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:数字音视频
LOCATION:紫金港北4-211
DTSTART;TZID=Asia/Shanghai:20260917T132500
DTEND;TZID=Asia/Shanghai:20260917T155000
END:VEVENT
BEGIN:VEVENT
SUMMARY:数字音视频
LOCATION:未知
DTSTART;TZID=Asia/Shanghai:20260924T132500
DTEND;TZID=Asia/Shanghai:20260924T155000
END:VEVENT
END:VCALENDAR""".encode()
    slots = parse_ics(ics)
    assert len(slots) == 1
    assert slots[0].location == "紫金港北4-211"
    assert slots[0].weeks == [1, 2]


def test_parse_ics_uses_global_first_date_for_relative_weeks():
    ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:第一周课程
DTSTART:20260907T080000
DTEND:20260907T094000
END:VEVENT
BEGIN:VEVENT
SUMMARY:第三周课程
DTSTART:20260921T080000
DTEND:20260921T094000
END:VEVENT
END:VCALENDAR""".encode()
    slots = parse_ics(ics)
    by_name = {slot.name: slot.weeks for slot in slots}
    assert by_name["第一周课程"] == [1]
    assert by_name["第三周课程"] == [3]


@pytest.mark.parametrize("repeat", [False, True])
def test_ics_keeps_rotating_rooms_and_calendar_week_offsets(repeat):
    rule = "RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=2\n" if repeat else ""
    events = "".join(
        f"BEGIN:VEVENT\nSUMMARY:实验\nLOCATION:{room}\n"
        f"DTSTART:{day}T080000\nDTEND:{day}T094000\n{rule}END:VEVENT\n"
        for day, room in [("20260907", "A101"), ("20260914", "B202")]
    )
    slots = parse_ics(f"BEGIN:VCALENDAR\nVERSION:2.0\n{events}END:VCALENDAR".encode())
    assert {s.location: s.weeks for s in slots} == (
        {"A101": [1, 3], "B202": [2, 4]} if repeat else {"A101": [1], "B202": [2]}
    )


def test_preview_warns_about_unresolved_week_even_with_every_week_label():
    data = "课程名称,星期,开始节次,周次\n待核周次,周一,1,每周\n".encode()
    result = parse_text_schedule(data, "test.csv")
    assert result.slots[0].weeks == []
    assert any("周次" in warning for warning in result.warnings)


@pytest.mark.parametrize("start,end", [
    ("23", "25"), ("25", "25"), ("5", "3"), ("1-25", ""), ("0", "1"), ("123", "24"),
])
def test_csv_invalid_periods_are_not_silently_rewritten(start, end):
    data = f"课程名称,星期,开始节次,结束节次,周次\n测试,周一,{start},{end},1-16周\n"
    with pytest.raises(ScheduleParseError, match="第 2 行") as exc:
        parse_text_schedule(data.encode(), "test.csv")
    assert exc.value.code == "CSV_INVALID_LESSON"


@pytest.mark.parametrize("weeks", ["1-54周", "1-8周，54周", "0-2周", "8-2周，10周", "1-8周，待定"])
def test_csv_out_of_range_weeks_require_review_of_whole_row(weeks):
    data = f"课程名称,星期,开始节次,周次\n测试,周一,1,{weeks}\n"
    result = parse_text_schedule(data.encode(), "test.csv")
    assert result.slots[0].weeks == []
    assert any("周次" in warning for warning in result.warnings)


def test_csv_accepts_period_and_week_boundaries():
    data = '课程名称,星期,节次,周次\n实验,周日,第23-24节,"1,53周"\n'
    slot = parse_text_schedule(data.encode(), "test.csv").slots[0]
    assert (slot.lesson_start, slot.lesson_end, slot.weeks) == (23, 24, [1, 53])


def test_csv_extra_fields_are_not_interpreted_as_locations():
    data = "课程名称,星期,节次,周次,地点\n实验,周日,2,1,3,5周,实验楼\n"
    with pytest.raises(ScheduleParseError, match="第 2 行"):
        parse_text_schedule(data.encode(), "test.csv")


def test_csv_oversized_field_reports_a_parse_error():
    import csv

    long_field = "a" * (csv.field_size_limit() + 1)
    data = f"课程名称,星期,节次,周次\n{long_field},周一,1,1-8周\n"
    with pytest.raises(ScheduleParseError) as exc:
        parse_text_schedule(data.encode(), "test.csv")
    assert exc.value.code == "CSV_INVALID"


def test_parse_ics_supports_rdate_and_exdate():
    rdate_ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:零散周次实验
LOCATION:实验楼 201
DTSTART;TZID=Asia/Shanghai:20260907T095500
DTEND;TZID=Asia/Shanghai:20260907T122000
RDATE;TZID=Asia/Shanghai:20260907T095500,20260921T095500,20260928T095500,20261026T095500
END:VEVENT
END:VCALENDAR
""".encode()
    rdate_slot = parse_ics(rdate_ics)[0]
    assert rdate_slot.name == "零散周次实验"
    assert rdate_slot.location == "实验楼 201"
    assert rdate_slot.weeks == [1, 3, 4, 8]

    exdate_ics = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
SUMMARY:调休剔除课程
LOCATION:KA304
DTSTART;TZID=Asia/Shanghai:20260914T095500
DTEND;TZID=Asia/Shanghai:20260914T122000
RRULE:FREQ=WEEKLY;COUNT=5
EXDATE;TZID=Asia/Shanghai:20260928T095500,20261005T095500
END:VEVENT
END:VCALENDAR
""".encode()
    exdate_slot = parse_ics(exdate_ics)[0]
    assert exdate_slot.weeks == [1, 2, 5]
