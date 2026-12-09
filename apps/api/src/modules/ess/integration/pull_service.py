"""Orchestrate ESS integration pulls (health, attendance, leave, OD, WFH, corrections, compoff)."""

from __future__ import annotations

import logging
from uuid import UUID, uuid4

from sqlalchemy.orm import Session

from core.config import settings
from modules.ess.integration.client import EssIntegrationClient, EssIntegrationClientError
from modules.ess.integration import cursors
from modules.ess.integration.upsert_attendance import AttendanceUpsertService
from modules.ess.integration.upsert_leave import LeaveUpsertService
from modules.ess.integration.upsert_requests import (
    CompoffUpsertService,
    CorrectionUpsertService,
    OnDutyUpsertService,
    WfhUpsertService,
)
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
        self._on_duty = OnDutyUpsertService(db)
        self._wfh = WfhUpsertService(db)
        self._corrections = CorrectionUpsertService(db)
        self._compoff = CompoffUpsertService(db)

    def _pull_resource(
        self,
        *,
        ctx: TenantContext,
        tenant_id: str,
        resource: str,
        force_full: bool,
        upsert,
        summary_key: str,
        summary: dict,
    ) -> None:
        try:
            since = None if force_full else cursors.get_cursor(tenant_id, resource)
            rows = self._client.fetch_all(resource, updated_since=since)
            stats = upsert(ctx, rows)
            watermark = stats.pop("watermark", None) if isinstance(stats, dict) else None
            if watermark:
                cursors.set_cursor(tenant_id, resource, str(watermark))
            summary[summary_key] = stats
        except Exception as exc:
            logger.exception("ESS %s pull failed", resource)
            summary["errors"].append(f"{resource}: {exc}")
            summary[summary_key] = {"error": str(exc)}

    def pull(self, *, force_full: bool = False) -> dict:
        if not settings.ess_integration_enabled:
            return {"status": "disabled", "message": "ESS_INTEGRATION_ENABLED is false"}

        resources = _enabled_resources()
        remote_tenant = _remote_tenant_id()
        local_tenant = _local_tenant_id()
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
            "on_duty_requests": None,
            "wfh_requests": None,
            "attendance_corrections": None,
            "compoff_requests": None,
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
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="attendance",
                force_full=force_full,
                upsert=self._attendance.upsert_rows,
                summary_key="attendance",
                summary=summary,
            )

        if "leave-requests" in resources or "leave_requests" in resources:
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="leave-requests",
                force_full=force_full,
                upsert=self._leave.upsert_rows,
                summary_key="leave_requests",
                summary=summary,
            )

        if "on-duty-requests" in resources or "on_duty_requests" in resources:
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="on-duty-requests",
                force_full=force_full,
                upsert=self._on_duty.upsert_rows,
                summary_key="on_duty_requests",
                summary=summary,
            )

        if "wfh-requests" in resources or "wfh_requests" in resources:
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="wfh-requests",
                force_full=force_full,
                upsert=self._wfh.upsert_rows,
                summary_key="wfh_requests",
                summary=summary,
            )

        if "attendance-corrections" in resources or "attendance_corrections" in resources:
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="attendance-corrections",
                force_full=force_full,
                upsert=self._corrections.upsert_rows,
                summary_key="attendance_corrections",
                summary=summary,
            )

        if "compoff-requests" in resources or "compoff_requests" in resources:
            self._pull_resource(
                ctx=ctx,
                tenant_id=tenant_id,
                resource="compoff-requests",
                force_full=force_full,
                upsert=self._compoff.upsert_rows,
                summary_key="compoff_requests",
                summary=summary,
            )

        core = [
            summary.get("attendance"),
            summary.get("leave_requests"),
            summary.get("on_duty_requests"),
            summary.get("attendance_corrections"),
            summary.get("compoff_requests"),
            summary.get("wfh_requests"),
        ]
        if summary["errors"] and all(v is None for v in core):
            summary["status"] = "error"
        elif summary["errors"]:
            summary["status"] = "partial"
        return summary
