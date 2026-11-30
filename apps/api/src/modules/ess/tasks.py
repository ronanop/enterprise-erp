"""ESS Celery tasks."""

from __future__ import annotations

import logging

from core.config import settings
from workers.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(name="ess.integration_pull")
def ess_integration_pull(force_full: bool = False) -> dict:
    """Pull attendance + leave from remote ESS Integration API."""
    if not settings.ess_integration_enabled:
        return {"status": "disabled"}

    from modules.ess.integration import cursors

    ttl = max(15, int(float(settings.ess_integration_interval_seconds or 5) * 3))
    if not cursors.acquire_pull_lock(ttl):
        return {"status": "skipped", "reason": "already_running"}

    from database.session import SessionLocal
    from modules.ess.integration.pull_service import EssIntegrationPullService

    db = SessionLocal()
    try:
        summary = EssIntegrationPullService(db).pull(force_full=force_full)
        db.commit()
        return summary
    except Exception as exc:
        db.rollback()
        logger.exception("ess.integration_pull failed")
        return {"status": "error", "message": str(exc)}
    finally:
        cursors.release_pull_lock()
        db.close()
