"""ORM 模型包。

模型定义见各子模块；通过本包统一导出，供 Alembic 和代码引用。
"""

from app.models.audit import AuditLog  # noqa: F401
from app.models.base import TimestampMixin  # noqa: F401
from app.models.content import Announcement, DynamicPage, DynamicPageVersion  # noqa: F401
from app.models.edu_grades import EduGradeSnapshot  # noqa: F401
from app.models.event import Event, EventRegistration  # noqa: F401
from app.models.image import Image, ProfileImage, StoredObject  # noqa: F401
from app.models.image_job import ImageProcessingJob  # noqa: F401
from app.models.passkey import UserPasskey, UserRecoveryCode  # noqa: F401
from app.models.preselection import (  # noqa: F401
    CourseCatalog,
    CoursePlan,
    CourseSelection,
    CourseSync,
)
from app.models.profile_layout import ProfileLayout  # noqa: F401
from app.models.report import Report  # noqa: F401
from app.models.schedule import Schedule  # noqa: F401
from app.models.schedule_appointment import (  # noqa: F401
    CalendarEvent,
    ScheduleAppointment,
    ScheduleAppointmentParticipant,
)
from app.models.schedule_group import ScheduleGroup, ScheduleGroupMember  # noqa: F401
from app.models.setting import SiteSetting  # noqa: F401
from app.models.third_party import UserThirdParty  # noqa: F401
from app.models.user import User, UserSession, VerificationChallenge  # noqa: F401
