"""原生 App 版本与官方源校验端点（返回离线 ML-DSA-65 签名的版本清单）。"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter

from app.api.response import ok
from app.core.config import settings

router = APIRouter(prefix="/app", tags=["app"])


def _read_text_source(inline_value: str, file_path: str) -> str:
    if inline_value and inline_value.strip():
        return inline_value.strip()
    if file_path:
        path = Path(file_path)
        try:
            if path.is_file():
                return path.read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""


@router.get("/release")
async def get_app_release():
    """返回由离线 ML-DSA-65 私钥签名的最新正式版元数据，供 App 原生层验签。"""
    manifest_raw = _read_text_source(
        settings.app_release_manifest_json,
        settings.app_release_manifest_file,
    )
    signature_b64 = _read_text_source(
        settings.app_release_signature_b64,
        settings.app_release_signature_file,
    )
    if not manifest_raw or not signature_b64:
        return ok({"configured": False, "algorithm": "ML-DSA-65"})

    try:
        parsed = json.loads(manifest_raw)
    except json.JSONDecodeError:
        return ok({"configured": False, "algorithm": "ML-DSA-65"})

    if not isinstance(parsed, dict):
        return ok({"configured": False, "algorithm": "ML-DSA-65"})

    return ok(
        {
            "configured": True,
            "algorithm": "ML-DSA-65",
            "manifest_json": manifest_raw,
            "signature_b64": signature_b64,
            "manifest": parsed,
        }
    )
