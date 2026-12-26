"""从教务处的选课附件包中只读取主课程表，其他成员不解压。"""

import re
import stat
import struct
import unicodedata
from io import BytesIO
from pathlib import PurePosixPath
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

from app.services.preselection_sheet import MAX_SHEET_BYTES, SheetError

MAX_ARCHIVE_BYTES = 50 * 1024 * 1024
_MAX_MEMBERS = 128
_MAX_DIRECTORY = 1024 * 1024
_ZIP_END = struct.Struct("<4s4H2IH")
_SHEETS = (".xlsx", ".xls")
_TERM = re.compile(
    r"(20[0-9]{2})(?:[-~/至](20[0-9]{2})(?:学年(?:度)?[-第]?|-第?|第)|学年(?:度)?第?)"
    r"([一二三123])(?![0-9])(?:学期)?"
)
_OTHER = re.compile(r"校际|跨校|体育|选课记录|学生名单|成绩单|重修|板块课|汇总表")
_MAIN = re.compile(
    r"(?:附件|附表)?[0-9一二三四五六七八九十()、:.-]*"
    r"(?:浙江理工大学|全校|本科生?|课程选课|选课)*课程信息表"
    r"(?:[0-9年月日号().、,:-]|暂定|日期|更新|修订|调整|截至|截止|最终|新版|第|版)*"
)


def _compact(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).translate(str.maketrans("—–_", "---"))
    return re.sub(r"\s+", "", text)


def _check_term(text: str, expected_term: str) -> None:
    for start, end, half in _TERM.findall(_compact(text)):
        half = half.translate(str.maketrans("一二三", "123"))
        if (end and int(end) != int(start) + 1) or f"{start}-{half}" != expected_term:
            raise SheetError("附件的学期与选课通知不符，请核对文件。")


def _check_directory(data: bytes) -> None:
    # ZipFile 初始化时会为整个中央目录创建对象。先限制目录，拒绝分卷和 ZIP64。
    # 最长 ZIP 注释占 65535 字节。
    end = data.rfind(b"PK\x05\x06", -(_ZIP_END.size + 65535))
    if end < 0 or not data.startswith(b"PK\x03\x04"):
        raise SheetError("附件不是有效的 ZIP 压缩包。")
    _, disk, start, local, total, size, offset, comment = _ZIP_END.unpack_from(data, end)
    if total > _MAX_MEMBERS or size > _MAX_DIRECTORY:
        raise SheetError("压缩包内文件过多，请只上传课程信息表。")
    if (
        disk
        or start
        or local != total
        or offset + size != end
        or end + _ZIP_END.size + comment != len(data)
    ):
        raise SheetError("不支持分卷或异常 ZIP 压缩包，请单独上传课程信息表。")


def _safe_path(info: ZipInfo) -> str:
    name = info.orig_filename
    path = unicodedata.normalize("NFKC", name).replace("\\", "/")
    if (
        len(path) > 512
        or re.match(r"[a-zA-Z]:", path)
        or ":" in name
        or any(unicodedata.category(ch) in {"Cc", "Cf"} for ch in path)
        or any(not part.rstrip(" .") for part in path.removesuffix("/").split("/"))
        or stat.S_IFMT(info.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR)
    ):
        raise SheetError("压缩包内包含不安全的路径或特殊文件，请单独上传课程信息表。")
    if info.flag_bits & (1 | 0x40 | 0x2000):
        raise SheetError("不支持加密压缩包，请单独上传课程信息表。")
    return path


def _select(archive: ZipFile, expected_term: str) -> tuple[ZipInfo, str]:
    entries = archive.infolist()
    if len(entries) > _MAX_MEMBERS:
        raise SheetError("压缩包内文件过多，请只上传课程信息表。")
    seen = set()
    matches = []
    for info in entries:
        path = _safe_path(info)
        if path.casefold() in seen:
            raise SheetError("压缩包内有重名文件，请单独上传课程信息表。")
        seen.add(path.casefold())
        name = info.orig_filename.replace("\\", "/").split("/")[-1]
        if (
            info.is_dir()
            or not name.lower().endswith(_SHEETS)
            or name.startswith(("~$", "._"))
            or "__MACOSX" in path.split("/")
            or _OTHER.search(_compact(path))
        ):
            continue
        # 教务处附件中的主表也写作“课表信息表”。只在匹配时统一名称，返回原文件名。
        stem = _compact(PurePosixPath(name).stem).replace("课表信息表", "课程信息表")
        if "课程信息表" not in stem:
            continue
        _check_term(path, expected_term)
        if len(name) > 180 or not _MAIN.fullmatch(_TERM.sub("", stem)):
            raise SheetError("无法确定主课程信息表，请单独上传核对后的表格。")
        matches.append((info, name))
    if len(matches) != 1:
        raise SheetError("压缩包内未找到唯一的课程信息表，请核对后单独上传。")
    return matches[0]


def extract_course_sheet(data: bytes, filename: str, *, expected_term: str) -> tuple[bytes, str]:
    """检查外层文件与学期，只提取一个 Excel，内容校验由 parse_course_sheet 完成。"""
    if not re.fullmatch(r"20[0-9]{2}-[12]", expected_term):
        raise SheetError("请先核对选课通知的学期。")
    _check_term(filename, expected_term)
    suffix = PurePosixPath(filename).suffix.lower()
    if suffix in _SHEETS:
        if not data or len(data) > MAX_SHEET_BYTES:
            raise SheetError("课程信息表为空或超过 12 MiB。")
        return data, filename
    if suffix != ".zip":
        raise SheetError("仅支持 .zip 附件包或 .xls、.xlsx 课程信息表。")
    if not data or len(data) > MAX_ARCHIVE_BYTES:
        raise SheetError("压缩包为空或超过 50 MiB。")
    try:
        _check_directory(data)
        # 未设置 UTF-8 标志的 Windows 中文 ZIP 使用 GBK 文件名。
        with ZipFile(BytesIO(data), metadata_encoding="gbk") as archive:
            info, name = _select(archive, expected_term)
            if not 0 < info.file_size <= MAX_SHEET_BYTES:
                raise SheetError("压缩包内课程信息表为空或超过 12 MiB。")
            if info.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                raise SheetError("压缩方式不支持，请单独上传课程信息表。")
            with archive.open(info) as stream:
                content = stream.read(MAX_SHEET_BYTES + 1)
            if len(content) != info.file_size:
                raise SheetError("压缩包内课程信息表不完整，请重新下载。")
            return content, name
    except SheetError:
        raise
    except Exception:
        raise SheetError("ZIP 附件包损坏或格式不支持，请单独上传课程信息表。") from None
