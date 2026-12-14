"""Private, complete snapshots uploaded by the user's local grade helper."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.response import ok
from app.core.database import get_db
from app.models.edu_grades import EduGradeSnapshot
from app.models.user import User
from app.services.edu_grades import decrypt_grade_rows, encrypt_grade_rows

router = APIRouter(prefix="/educlient", tags=["educlient"])


class GradeRow(BaseModel):
    model_config = ConfigDict(extra="forbid", str_max_length=512)
    year: str
    semester: str
    course_code: str
    course_name: str = Field(min_length=1)
    credits: str
    score: str
    grade_point: str


class SnapshotWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_id: UUID
    base_revision: int = Field(ge=0)
    school_binding: str = Field(pattern=r"^[0-9a-f]{64}$")
    grades: list[GradeRow] = Field(max_length=5000)


def snapshot_response(response, user_id, snapshot):
    response.headers["Cache-Control"] = "private, no-store"
    grades = (
        decrypt_grade_rows(
            snapshot.grades,
            user_id=user_id,
            school_binding=snapshot.school_binding,
        )
        if snapshot
        else []
    )
    return ok(
        {
            "owner_id": str(user_id),
            "revision": snapshot.revision if snapshot else 0,
            "synced_at": snapshot.synced_at.isoformat() if snapshot else None,
            "grades": grades,
        }
    )


@router.get("/grade-snapshot")
async def get_snapshot(
    response: Response, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    return snapshot_response(response, user.id, await db.get(EduGradeSnapshot, user.id))


@router.put("/grade-snapshot")
async def save_snapshot(
    body: SnapshotWrite,
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    # Bind delayed browser results to the initiating principal even after a token refresh.
    if body.owner_id != user.id:
        raise HTTPException(
            403, detail={"code": "GRADE_OWNER_CHANGED", "message": "小站账号已切换，请重新同步"}
        )
    # Lock the parent so two first-time inserts and later replacements are serialized alike.
    await db.execute(select(User.id).where(User.id == user.id).with_for_update())
    snapshot = await db.get(EduGradeSnapshot, user.id)
    if snapshot and snapshot.school_binding != body.school_binding:
        raise HTTPException(
            409,
            detail={
                "code": "GRADE_SCHOOL_CHANGED",
                "message": "教务账号与已保存成绩不符，已保留原成绩",
            },
        )
    if body.base_revision != (snapshot.revision if snapshot else 0):
        raise HTTPException(
            409,
            detail={
                "code": "GRADE_REVISION_CHANGED",
                "message": "其他设备已同步，已保留较新的成绩",
            },
        )
    if snapshot is None:
        snapshot = EduGradeSnapshot(user_id=user.id, school_binding=body.school_binding)
        db.add(snapshot)
    snapshot.revision = body.base_revision + 1
    snapshot.grades = encrypt_grade_rows(
        [row.model_dump() for row in body.grades],
        user_id=user.id,
        school_binding=body.school_binding,
    )
    snapshot.synced_at = datetime.now(UTC)
    await db.commit()
    return snapshot_response(response, user.id, snapshot)
