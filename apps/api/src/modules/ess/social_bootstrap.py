"""Ensure ESS feed/story tables exist; require MinIO for media in production."""

from __future__ import annotations

from sqlalchemy.orm import Session

from core import object_storage
from core.config import settings
from core.exceptions import AppException

_tables_ready = False

_FEED_STORY_TABLES = (
    ("hr_ess_feed_post", "HrEssFeedPost"),
    ("hr_ess_feed_media", "HrEssFeedMedia"),
    ("hr_ess_feed_like", "HrEssFeedLike"),
    ("hr_ess_feed_comment", "HrEssFeedComment"),
    ("hr_ess_story", "HrEssStory"),
    ("hr_ess_story_view", "HrEssStoryView"),
    ("hr_ess_story_like", "HrEssStoryLike"),
    ("hr_ess_story_mention", "HrEssStoryMention"),
    ("hr_ess_story_highlight", "HrEssStoryHighlight"),
    ("hr_ess_story_highlight_item", "HrEssStoryHighlightItem"),
)


def ensure_ess_social_tables(db: Session) -> None:
    """Create missing ESS social tables (Coolify/prod mid-migration safety net)."""
    global _tables_ready
    if _tables_ready:
        return

    from sqlalchemy import inspect, text

    from database.base import Base

    # Keep FK targets importable for create_all.
    from modules.foundation.models.security import SecTenant  # noqa: F401
    from modules.hr.models import ess_feed as feed_models
    from modules.hr.models import ess_story as story_models
    from modules.master_data.models.employee import MasterEmployee  # noqa: F401
    from modules.organization.models.company import OrgCompany  # noqa: F401

    bind = db.get_bind()
    insp = inspect(bind)
    missing: list = []
    model_by_name = {
        "HrEssFeedPost": feed_models.HrEssFeedPost,
        "HrEssFeedMedia": feed_models.HrEssFeedMedia,
        "HrEssFeedLike": feed_models.HrEssFeedLike,
        "HrEssFeedComment": feed_models.HrEssFeedComment,
        "HrEssStory": story_models.HrEssStory,
        "HrEssStoryView": story_models.HrEssStoryView,
        "HrEssStoryLike": story_models.HrEssStoryLike,
        "HrEssStoryMention": story_models.HrEssStoryMention,
        "HrEssStoryHighlight": story_models.HrEssStoryHighlight,
        "HrEssStoryHighlightItem": story_models.HrEssStoryHighlightItem,
    }
    for table_name, model_name in _FEED_STORY_TABLES:
        if not insp.has_table(table_name, schema="hr"):
            missing.append(model_by_name[model_name].__table__)

    if missing:
        with bind.begin() as conn:
            conn.execute(text("CREATE SCHEMA IF NOT EXISTS hr"))
        Base.metadata.create_all(bind=bind, tables=missing, checkfirst=True)

    _tables_ready = True


def require_minio_for_ess_media() -> None:
    """Feed/story media must land in MinIO (except local/dev/test fallback)."""
    if object_storage.is_enabled():
        return
    env = (settings.environment or "").strip().lower()
    if env in {"local", "development", "dev", "test"}:
        return
    raise AppException(
        "Upload failed. MinIO object storage is not configured — "
        "set OBJECT_STORAGE_BACKEND=minio and S3_* on the API."
    )
