"""Orchestrate ESS integration pulls (health, attendance, leave-requests)."""

from __future__ import annotations

import logging
from uuid import UUID, uuid4

from sqlalchemy.orm import Session

from core.config import settings
from modules.ess.integration import cursors
from modules.ess.integration.client import EssIntegrationClient, EssIntegrationClientError
from modules.ess.integration.upsert_attendance import AttendanceUpsertService
from modules.ess.integration.upsert_leave import LeaveUpsertService
from modules.foundation.domain.value_objects import TenantContext

logger = logging.getLogger(__name__)


def _enabled_resources() -> set[str]:
    raw = settings.ess_integration_resources or "health,attendance,leave-requests"
    return {p.strip().lower() for p in raw.split(",") if p.strip()}


def _remote_tenant_id() -> str:
    tenant_raw = (settings.ess_integration_tenant_id or "").strip()
    if not tenant_raw:
        raise EssIntegrationClientError("ESS_INTEGRATION_TENANT_ID is required")
    return tenant_raw


def _local_tenant_id() -> str:
    """Tenant used for local employee/leave/attendance writes + Redis cursors."""
    local = (settings.ess_integration_local_tenant_id or "").strip()
    return local or _remote_tenant_id()


def _system_ctx() -> TenantContext:
    return TenantContext(
        tenant_id=UUID(_local_tenant_id()),
        user_id=uuid4(),
        user_type="super_admin",
        all_companies=True,
        tenant_wide=True,
        admin_module_keys=frozenset({"hr"}),
    )


class EssIntegrationPullService:
    def __init__(self, db: Session, client: EssIntegrationClient | None = None) -> None:
        self._db = db
        self._client = client or EssIntegrationClient()
        self._attendance = AttendanceUpsertService(db)
        self._leave = LeaveUpsertService(db)

    def pull(self, *, force_full: bool = False) -> dict:
        if not settings.ess_integration_enabled:
            return {"status": "disabled", "message": "ESS_INTEGRATION_ENABLED is false"}

        resources = _enabled_resources()
        remote_tenant = _remote_tenant_id()
        local_tenant = _local_tenant_id()
        # Cursors are per local HRMS install (not remote tenant id).
        tenant_id = local_tenant
        ctx = _system_ctx()
        summary: dict = {
            "status": "ok",
            "tenant_id": local_tenant,
            "remote_tenant_id": remote_tenant,
            "resources": sorted(resources),
            "health": None,
            "attendance": None,
            "leave_requests": None,
            "errors": [],
        }

        if "health" in resources:
            try:
                summary["health"] = self._client.health()
            except Exception as exc:
                logger.warning("ESS health check failed: %s", exc)
                summary["errors"].append(f"health: {exc}")
                summary["health"] = {"ok": False, "error": str(exc)}

        if "attendance" in resources:
            try:
                since = None if force_full else cursors.get_cursor(tenant_id, "attendance")
                rows = self._client.fetch_all("attendance", updated_since=since)
                stats = self._attendance.upsert_rows(ctx, rows)
                watermark = stats.pop("watermark", None)
                if watermark:
                    cursors.set_cursor(tenant_id, "attendance", str(watermark))
                elif rows and not since:
                    # First full pull with no updated_at — still advance with empty marker
                    pass
                summary["attendance"] = stats
            except Exception as exc:
                logger.exception("ESS attendance pull failed")
                summary["errors"].append(f"attendance: {exc}")
                summary["attendance"] = {"error": str(exc)}

        if "leave-requests" in resources or "leave_requests" in resources:
            try:
                since = None if force_full else cursors.get_cursor(tenant_id, "leave-requests")
                rows = self._client.fetch_all("leave-requests", updated_since=since)
                stats = self._leave.upsert_rows(ctx, rows)
                watermark = stats.pop("watermark", None)
                if watermark:
                    cursors.set_cursor(tenant_id, "leave-requests", str(watermark))
                summary["leave_requests"] = stats
            except Exception as exc:
                logger.exception("ESS leave-requests pull failed")
                summary["errors"].append(f"leave-requests: {exc}")
                summary["leave_requests"] = {"error": str(exc)}

        if (
            summary["errors"]
            and summary.get("attendance") is None
            and summary.get("leave_requests") is None
        ):
            summary["status"] = "error"
        elif summary["errors"]:
            summary["status"] = "partial"
        return summary
