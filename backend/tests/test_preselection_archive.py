"""所有教学数据及 ZIP 均在内存中构造。"""

import stat
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import pytest
from openpyxl import Workbook

from app.services import preselection_archive as archive
from app.services.preselection_archive import extract_course_sheet
from app.services.preselection_sheet import SheetError, parse_course_sheet

TERM = "2026-2"
MAIN = "附件一：2026-2027-2课程信息表（暂定2026.12.01）.xlsx"
TIMETABLE = "附件4.2026-2027-2课表信息表12.25（暂定）.xlsx"


def pack(*items):
    out = BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        for name, data in items:
            z.writestr(name, data)
    return out.getvalue()


def extract(data, name="附件.zip"):
    return extract_course_sheet(data, name, expected_term=TERM)


@pytest.mark.parametrize("main", [MAIN, TIMETABLE])
def test_only_reads_main_sheet_and_preserves_filename(monkeypatch, main):
    book = Workbook()
    book.active.append(["2026-2027学年第二学期课程信息表"])
    book.active.append(["课程代码", "课程名称", "教学班", "上课时间"])
    book.active.append(["00011", "示例课", "01", "周三第3-4节1-16周"])
    xls = BytesIO()
    book.save(xls)
    payload = xls.getvalue()
    data = pack(
        ("附件/", b""),
        ("附件/" + main, payload),
        ("附件/附件2.本科生选课记录表.xls", b"ignore"),
        ("附件/附件5.校际选修课表信息表汇总表.xlsx", b"ignore"),
        ("选课材料/体育课程信息表.xlsx", b"ignore"),
        ("选课材料/校际选修课程信息汇总表.xls", b"ignore"),
        ("选课材料/校际选修课程信息表.xlsx", b"ignore"),
        ("选课材料/操作手册.pdf", b"ignore"),
        ("说明.docx", b"ignore"),
        ("__MACOSX/._" + MAIN, b"ignore"),
        ("~$" + MAIN, b"ignore"),
    )
    opened = []
    original = ZipFile.open

    def tracked(self, member, *args, **kwargs):
        opened.append(member.filename)
        return original(self, member, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(ZipFile, "open", tracked)
        content, name = extract(data, "附件.ZIP")
    assert (content, name) == (payload, main)
    assert opened == ["附件/" + main]
    rows, warnings = parse_course_sheet(content, name, expected_term=TERM)
    assert len(rows) == 1 and rows[0]["slots"][0]["weekday"] == 2
    assert warnings == []


@pytest.mark.parametrize(
    "name",
    [
        "附件3.2026-2027-2课程信息表（暂定1225）.xlsx",
        TIMETABLE,
        "附件2.2026-2027学年第2学期课程信息表（暂定）.xls",
        "1、浙江理工大学2026—2027学年第二学期本科生课程信息表.XLSX",
        "2026-2027-2 课程信息表（暂定）20261206.xls",
        "课程信息表.xlsx",
    ],
)
def test_gbk_zip_names(name):
    encoded = name.encode("gbk")
    placeholder = b"Z" * len(encoded)
    data = pack((placeholder.decode(), b"xls")).replace(placeholder, encoded)
    assert extract(data) == (b"xls", name)


@pytest.mark.parametrize(
    ("name", "inner"),
    [
        ("2026-2027-1附件.zip", MAIN),
        ("附件.zip", "2026-2027学年第一学期课程信息表.xls"),
        ("附件.zip", "2025-2026-2/课程信息表.xls"),
        ("附件.zip", "2026-2028-2课程信息表.xlsx"),
        ("附件.zip", "2026-2027-1课程信息表.xlsx"),
        ("附件.zip", "附件/" + TIMETABLE.replace("2026-2027-2", "2026-2027-1")),
    ],
)
def test_reject_explicit_wrong_term_in_package_folder_or_sheet(name, inner):
    with pytest.raises(SheetError, match="学期"):
        extract(pack((inner, b"xls")), name)


@pytest.mark.parametrize(
    "names",
    [
        ["学生选课记录表.xlsx", "体育课程信息表.xls", "校际选修课程信息汇总表.xlsx"],
        ["a/" + MAIN, "b/" + MAIN],
        [MAIN, "课程信息表.xlsx"],
        [MAIN, "附件/" + TIMETABLE],
        [MAIN, "不确定课表信息表.xlsx"],
        [TIMETABLE, "课表信息表操作说明.xls"],
        [MAIN, "不确定课程信息表.xlsx"],
        [MAIN, MAIN.upper()],
        ["课程信息表.xlsm", "附件.zip"],
    ],
)
def test_reject_unknown_or_ambiguous(names):
    with pytest.raises(SheetError):
        extract(pack(*[(name, b"untrusted") for name in names]))


@pytest.mark.parametrize(
    "path", ["../private.pdf", "/private.pdf", r"C:\private.pdf", r"a\..\private.pdf"]
)
def test_unsafe_paths_in_any_member(path):
    with pytest.raises(SheetError, match="不安全") as error:
        extract(pack((MAIN, b"xls"), (path, b"ignore")))
    assert "private" not in str(error.value)


def test_reject_link_and_encryption():
    link = ZipInfo("other.xls")
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    with pytest.raises(SheetError, match="特殊文件"):
        extract(pack((MAIN, b"xls"), (link, b"target")))
    data = bytearray(pack((MAIN, b"xls")))
    data[data.index(b"PK\x01\x02") + 8] |= 1
    with pytest.raises(SheetError, match="加密"):
        extract(data)


def test_sheet_passthrough_size_limits_and_corruption(monkeypatch):
    for name in ("清单.xlsx", "课程信息表.XLS"):
        assert extract(b"raw", name) == (b"raw", name)
    with pytest.raises(SheetError, match="学期"):
        extract(b"xls", "2026-2027-1课程信息表.xlsx")
    with pytest.raises(SheetError):
        extract(b"xls", "课程信息表.csv")
    with pytest.raises(SheetError):
        extract(b"broken")
    with pytest.raises(SheetError, match="学期"):
        extract_course_sheet(b"xls", MAIN, expected_term="")
    corrupt = pack((ZipInfo(MAIN), b"original")).replace(b"original", b"tampered")
    with pytest.raises(SheetError, match="损坏"):
        extract(corrupt)
    data = pack((MAIN, b"x" * 4096), ("other.doc", b"ignore"))
    monkeypatch.setattr(archive, "MAX_SHEET_BYTES", 100)
    for body, name in [(data, "附件.zip"), (b"x" * 101, MAIN)]:
        with pytest.raises(SheetError, match="12 MiB"):
            extract(body, name)
    monkeypatch.setattr(archive, "_MAX_MEMBERS", 1)
    with pytest.raises(SheetError, match="文件过多"):
        extract(data)
    monkeypatch.setattr(archive, "MAX_ARCHIVE_BYTES", len(data) - 1)
    with pytest.raises(SheetError, match="50 MiB"):
        extract(data)
