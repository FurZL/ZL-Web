"""通用工具：请求 ID、日志脱敏等。"""

from __future__ import annotations

import re
import uuid

_LOG_CONTROL_RE = re.compile(r"[\r\n\x00-\x1f\x7f]+")


def sanitize_log_value(value: object) -> str:
    """移除日志中的换行与控制字符，防止日志注入。"""
    return _LOG_CONTROL_RE.sub(" ", str(value)).strip()


def new_request_id() -> str:
    return uuid.uuid4().hex[:16]


def mask_email(email: str) -> str:
    clean = sanitize_log_value(email)
    if "@" not in clean:
        return "***"
    local, domain = clean.split("@", 1)
    if len(local) <= 2:
        visible = local[0] + "*"
    else:
        visible = local[0] + "***" + local[-1]
    return f"{visible}@{domain}"


def mask_phone(phone: str) -> str:
    clean = sanitize_log_value(phone)
    if len(clean) <= 4:
        return "***"
    return clean[:3] + "****" + clean[-4:]


def mask_ip(ip: str) -> str:
    parts = ip.split(".")
    if len(parts) == 4:
        return f"{parts[0]}.{parts[1]}.*.*"
    return "***"
