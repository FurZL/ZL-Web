"""Only display fields from a complete school record are accepted."""

import re
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

TERM = r"^20[0-9]{2}-[123]$"


class SelectedClass(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    code: str = Field(pattern=r"^[a-zA-Z0-9_-]+$", max_length=100)
    group: str = Field(max_length=100)
    course: str = Field(min_length=1, max_length=250)
    teacher: str = Field(max_length=250)
    time: str = Field(max_length=500)
    location: str = Field(max_length=500)
    credits: str = Field(pattern=r"^(?:[0-9]+(?:\.[0-9]+)?)?$", max_length=16)
    taken: str = Field(pattern=r"^[0-9]*$", max_length=10)
    capacity: str = Field(pattern=r"^[0-9]*$", max_length=10)
    state: Literal["已选", "待筛选", "未选上", "待核对"]

    @field_validator("*")
    @classmethod
    def display_text(cls, value: str) -> str:
        if value != value.strip() or re.search(r"[\x00-\x1f\x7f<>]", value):
            raise ValueError("选课字段格式不正确")
        return value


class SelectionSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    term: str = Field(pattern=TERM)
    firstRound: bool
    identity: Literal["verified", "missing"]
    complete: bool
    rows: list[SelectedClass] = Field(max_length=60)

    @model_validator(mode="after")
    def complete_records(self) -> Self:
        if not self.complete:
            raise ValueError("只允许同步完整的选课记录")
        year, semester = self.term.split("-")
        seen = set()
        for row in self.rows:
            prefix = f"({year}-{int(year) + 1}-{semester})-{row.code}-"
            if not row.group.startswith(prefix) or not re.fullmatch(
                r"[0-9]{2}[A-Z]?|[0-9]{4}", row.group[len(prefix):]
            ):
                raise ValueError("学期、课号和班号必须一致")
            if row.group in seen:
                raise ValueError("教学班重复")
            seen.add(row.group)
        return self


class SelectionRevision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    owner_id: UUID
    base_revision: int = Field(ge=0, strict=True)


class SelectionWrite(SelectionRevision):
    confirmed: StrictBool
    selection: SelectionSnapshot

    @field_validator("confirmed")
    @classmethod
    def require_confirmation(cls, value: bool) -> bool:
        if not value:
            raise ValueError("请先确认学校账号和同步范围")
        return value
