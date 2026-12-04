"""Build the installable static download from the extension runtime files."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

source = Path(__file__).resolve().parent
target = source.parent / "frontend/public/downloads/furzl-school-helper.zip"
target.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(target, "w") as archive:
    for path in sorted(source.iterdir()):
        if path.suffix in {".js", ".json", ".html", ".css"}:
            entry = ZipInfo(path.name)
            entry.compress_type = ZIP_DEFLATED
            archive.writestr(entry, path.read_bytes().replace(b"\r\n", b"\n"))
