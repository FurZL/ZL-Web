"""API v1 路由装配。"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.endpoints import (
    admin_audit,
    admin_dashboard,
    admin_events,
    admin_images,
    admin_schedule,
    admin_settings,
    admin_users,
    announcements,
    app_release,
    auth,
    captcha,
    club,
    curriculum,
    events,
    grade_snapshot,
    health,
    images,
    oauth,
    pages,
    passkeys,
    preselection,
    profile,
    schedule,
    schedule_groups,
    site,
)

api_router = APIRouter()

api_router.include_router(health.router, tags=["health"])
api_router.include_router(app_release.router)
api_router.include_router(auth.router)
api_router.include_router(passkeys.router)
api_router.include_router(oauth.router)
api_router.include_router(images.router)
api_router.include_router(profile.router)
api_router.include_router(schedule_groups.router)
api_router.include_router(schedule.router)
api_router.include_router(pages.router)
api_router.include_router(events.router)
api_router.include_router(curriculum.router)
api_router.include_router(grade_snapshot.router)
api_router.include_router(preselection.router)
api_router.include_router(admin_events.router)
api_router.include_router(admin_audit.router)
api_router.include_router(admin_dashboard.router)
api_router.include_router(site.router)
api_router.include_router(club.router)
api_router.include_router(captcha.router)
api_router.include_router(announcements.router)
api_router.include_router(admin_users.router)
api_router.include_router(admin_images.router)
api_router.include_router(admin_schedule.router)
api_router.include_router(admin_settings.router)
