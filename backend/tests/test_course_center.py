from datetime import UTC, datetime

from app.services.course_center import round_window


def test_china_time_round_boundaries_and_unknowns():
    first = "1.第一轮选课：2026年12月28日（周一）13:00—2027年1月4日（周一）13:00"
    later = "第7轮：2027-01-05 09:00 至 01-06 17:00"
    lines = [first, later, "第三轮：另行通知"]
    start = datetime(2026, 12, 28, 5, tzinfo=UTC)
    assert round_window(lines, start)["round"] == 1
    assert round_window(lines, start)["phase"] == "open"
    next_round = round_window(lines, datetime(2027, 1, 4, 5, tzinfo=UTC))
    assert next_round["phase"] == "upcoming" and next_round["round"] == 7
    assert round_window(lines, datetime(2027, 1, 6, 9, tzinfo=UTC))["phase"] == "unknown"
    assert round_window([first, first.replace("第一", "第二")], start)["phase"] == "unknown"
    for invalid in ["第一轮：开学第1周", first.replace("28日", "32日"), first.replace("—", "，")]:
        assert round_window([invalid], start)["round"] is None
