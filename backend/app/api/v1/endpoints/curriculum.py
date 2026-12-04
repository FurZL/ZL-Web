"""Preview a user-supplied ZSTU curriculum plan."""

import asyncio

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile

from app.api.deps import get_current_user
from app.api.response import ok
from app.models.user import User
from app.services.curriculum_pdf import MAX_BYTES, CurriculumPdfError, parse_curriculum_pdf

router = APIRouter(prefix="/educlient", tags=["educlient"])


@router.post("/curriculum-preview")
async def preview_curriculum(
    response: Response,
    file: UploadFile = File(...),
    _user: User = Depends(get_current_user),
):
    data = await file.read(MAX_BYTES + 1)
    await file.close()
    try:
        plan = await asyncio.to_thread(parse_curriculum_pdf, data)
    except CurriculumPdfError as exc:
        raise HTTPException(422, detail={"code": exc.code, "message": exc.message}) from exc
    response.headers["Cache-Control"] = "private, no-store"
    return ok(plan.to_dict())
