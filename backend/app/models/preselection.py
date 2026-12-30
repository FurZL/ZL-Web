"""按学期分开存储课程目录与私有预选。"""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class CourseCatalog(Base):
    __tablename__ = "course_catalogs"

    term: Mapped[str] = mapped_column(String(6), primary_key=True)
    notice: Mapped[dict] = mapped_column(JSONB)
    courses: Mapped[list[dict]] = mapped_column(JSONB)
    digest: Mapped[str] = mapped_column(String(64))
    manual: Mapped[bool]
    revision: Mapped[int]
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CoursePlan(Base):
    __tablename__ = "course_plans"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    term: Mapped[str] = mapped_column(String(6), primary_key=True)
    snapshot: Mapped[str] = mapped_column(Text)
    revision: Mapped[int]
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CourseSelection(Base):
    """用户自己核验的校方结果。删除后保留版本，防止旧设备覆盖。"""

    __tablename__ = "course_selections"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    term: Mapped[str] = mapped_column(String(6), primary_key=True)
    revision: Mapped[int]
    snapshot: Mapped[str | None] = mapped_column(Text)
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CourseSync(Base):
    __tablename__ = "course_sync"

    source: Mapped[str] = mapped_column(String(16), primary_key=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note: Mapped[str] = mapped_column(Text)
