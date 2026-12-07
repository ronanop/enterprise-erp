"""Pull punches from external biometric bridge → local punch log + attendance."""

from __future__ import annotations

import logging
import re
from datetime import date, datetime, timedelta, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import settings
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.biometric_bridge import cursors
from modules.hr.biometric_bridge.client import (
    BiometricBridgeClient,
    BiometricBridgeClientError,
)
from modules.hr.models.biometric_device import HrBiometricDevice
from modules.hr.repository.compoff_bio_repository import BiometricPunchRepository
from modules.hr.service.compoff_bio_service import BiometricDeviceService
from modules.master_data.service.employee_service import EmployeeService
from modules.organization.models.branch import OrgBranch
from modules.organization.models.company import OrgCompany

logger = logging.getLogger(__name__)

_DEVICE_LOCAL_TZ = timezone(timedelta(hours=5, minutes=30))
_DEFAULT_DEVICE_CODE = "BIO-BRIDGE"
_PREFIX_COMPANY = {
    "CT": "CACHETECH",
    "VPL": "ENT-001",
    "CDPL": "DEMOCO",
    "RS": "DEMOCO",
}


def _local_tenant_id() -> str:
    local = (settings.biometric_bridge_local_tenant_id or "").strip()
    if local:
        return local
    fallback = (settings.ess_integration_local_tenant_id or "").strip()
    if fallback:
        return fallback
    raise BiometricBridgeClientError(
        "BIOMETRIC_BRIDGE_LOCAL_TENANT_ID (or ESS_INTEGRATION_LOCAL_TENANT_ID) is required"
    )


def _system_ctx() -> TenantContext:
    return TenantContext(
        tenant_id=UUID(_local_tenant_id()),
        user_id=uuid4(),
        user_type="super_admin",
        all_companies=True,
        tenant_wide=True,
        admin_module_keys=frozenset({"hr"}),
    )


def _parse_punch_datetime(item: dict) -> datetime | None:
    """Parse bridge punch time as device-local IST.

    Bridge payloads often stamp wall-clock IST with a trailing ``Z``. Prefer the
    naive ``normalized_json.punch_datetime`` / raw_record stamp and attach +05:30
    so attendance lines match on-site device pulls.
    """
    norm = item.get("normalized_json") if isinstance(item.get("normalized_json"), dict) else {}
    candidates: list[str] = []
    for raw in (
        norm.get("punch_datetime"),
        item.get("punch_datetime"),
    ):
        if raw:
            candidates.append(str(raw).strip())
    raw_record = str(item.get("raw_record") or "")
    m = re.search(r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})", raw_record)
    if m:
        candidates.append(m.group(1))

    for text in candidates:
        cleaned = text.replace(" ", "T")
        # Drop false UTC marker — treat as IST wall clock.
        if cleaned.endswith("Z") or cleaned.endswith("z"):
            cleaned = cleaned[:-1]
        if "+" in cleaned[10:] or cleaned.count("-") > 2:
            # Real offset present — parse as-is then convert to IST for day key.
            try:
                dt = datetime.fromisoformat(cleaned)
            except ValueError:
                continue
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=_DEVICE_LOCAL_TZ)
            return dt
        try:
            naive = datetime.fromisoformat(cleaned)
        except ValueError:
            continue
        if naive.tzinfo is None:
            return naive.replace(tzinfo=_DEVICE_LOCAL_TZ)
        return naive
    return None


def _item_key(item: dict) -> str:
    dedupe = str(item.get("deduplication_key") or "").strip()
    if dedupe:
        return dedupe
    serial = str(item.get("device_serial") or "").strip()
    code = str(item.get("employee_code") or "").strip().upper()
    punched = str(item.get("punch_datetime") or "").strip()
    ptype = str(item.get("punch_type") or "").strip()
    return f"{serial}|{code}|{punched}|{ptype}"


def _watermark_value(item: dict) -> str | None:
    for key in ("received_at", "punch_datetime"):
        raw = item.get(key)
        if raw:
            return str(raw)
    return None


class BiometricBridgePullService:
    def __init__(self, db: Session, client: BiometricBridgeClient | None = None) -> None:
        self._db = db
        self._client = client or BiometricBridgeClient()
        self._employees = EmployeeService(db)
        self._punches = BiometricPunchRepository(db)
        self._devices = BiometricDeviceService(db)

    def health_probe(self) -> dict:
        health = self._client.health()
        live_count = 0
        try:
            live_count = len(self._client.fetch_live())
        except Exception as exc:
            logger.info("Biometric bridge live probe failed: %s", exc)
        ok = True
        if isinstance(health, dict):
            status = str(health.get("status") or "").lower()
            if status and status not in {"ok", "healthy", "up"}:
                ok = False
        return {
            "ok": ok,
            "health": health,
            "live_items": live_count,
            "service": (
                health.get("service")
                if isinstance(health, dict)
                else "biometric-bridge"
            ),
        }

    def pull(self, *, force_full: bool = False) -> dict:
        if not settings.biometric_bridge_enabled:
            return {
                "status": "disabled",
                "message": "BIOMETRIC_BRIDGE_ENABLED is false",
            }

        tenant_id = _local_tenant_id()
        ctx = _system_ctx()
        summary: dict = {
            "status": "ok",
            "tenant_id": tenant_id,
            "fetched": 0,
            "created": 0,
            "existing": 0,
            "unmatched": 0,
            "skipped": 0,
            "attendance_created": 0,
            "attendance_updated": 0,
            "unmatched_codes": [],
            "errors": [],
            "health": None,
        }

        try:
            summary["health"] = self.health_probe()
        except Exception as exc:
            summary["errors"].append(f"health: {exc}")
            summary["health"] = {"ok": False, "error": str(exc)[:240]}

        since = None if force_full else cursors.get_cursor(tenant_id, "punches")
        try:
            rows = self._client.fetch_punches(since=since)
            # Merge live feed so newest machine hits are not missed when
            # /punches lags slightly behind /punches/live.
            try:
                live_rows = self._client.fetch_live()
            except Exception as exc:
                live_rows = []
                summary["errors"].append(f"live: {exc}")
            by_key: dict[str, dict] = {}
            for item in [*rows, *live_rows]:
                by_key[_item_key(item)] = item
            items = list(by_key.values())
            summary["fetched"] = len(items)
        except Exception as exc:
            logger.exception("Biometric bridge fetch failed")
            summary["status"] = "error"
            summary["errors"].append(f"fetch: {exc}")
            return summary

        if since and not force_full:
            # Client-side filter if the remote ignores `since`.
            filtered: list[dict] = []
            for item in items:
                stamp = _watermark_value(item) or ""
                if stamp >= since:
                    filtered.append(item)
            items = filtered
            summary["fetched"] = len(items)

        device_by_serial = self._device_map(ctx)
        company_branch = self._company_branch_map(ctx)
        rebuild_keys: set[tuple[UUID, UUID, UUID, date]] = set()
        unmatched: set[str] = set()
        max_watermark: str | None = since

        for item in items:
            wm = _watermark_value(item)
            if wm and (max_watermark is None or wm > max_watermark):
                max_watermark = wm

            code = str(item.get("employee_code") or "").strip().upper()
            punched_at = _parse_punch_datetime(item)
            if not code or punched_at is None:
                summary["skipped"] += 1
                continue

            emp = self._employees.resolve_by_machine_code(ctx, None, code)
            serial = str(
                item.get("device_serial")
                or (item.get("normalized_json") or {}).get("device_serial")
                or ""
            ).strip()
            device = device_by_serial.get(serial.upper()) if serial else None
            device_code = (
                (device.device_code if device else None)
                or (serial[:50] if serial else None)
                or _DEFAULT_DEVICE_CODE
            )
            device_id = device.id if device else None

            if emp is not None:
                company_id = emp.company_id
                branch_id = emp.branch_id
                employee_id = emp.id
            else:
                summary["unmatched"] += 1
                unmatched.add(code)
                company_id, branch_id = self._guess_company_branch(code, company_branch)
                employee_id = None

            if company_id is None or branch_id is None:
                summary["skipped"] += 1
                continue

            day = punched_at.astimezone(_DEVICE_LOCAL_TZ).date()
            notes_bits = [
                "biometric_bridge",
                str(item.get("punch_type") or "").strip() or None,
                str(item.get("verification_type") or "").strip() or None,
                str(item.get("location_name") or "").strip() or None,
            ]
            notes = ":".join(b for b in notes_bits if b)

            _, created_flag = self._punches.upsert(
                ctx,
                company_id=company_id,
                branch_id=branch_id,
                device_id=device_id,
                device_code=str(device_code),
                employee_id=employee_id,
                employee_code_raw=code,
                punched_at=punched_at,
                attendance_date=day,
                notes=notes[:500],
            )
            if created_flag:
                summary["created"] += 1
            else:
                summary["existing"] += 1
            if employee_id is not None:
                rebuild_keys.add((company_id, branch_id, employee_id, day))

        for company_id, branch_id, emp_id, day in rebuild_keys:
            try:
                result = self._devices._rebuild_attendance_day(
                    ctx,
                    company_id=company_id,
                    branch_id=branch_id,
                    employee_id=emp_id,
                    attendance_date=day,
                )
                if result == "created":
                    summary["attendance_created"] += 1
                elif result == "updated":
                    summary["attendance_updated"] += 1
            except Exception as exc:
                logger.warning(
                    "Biometric bridge attendance rebuild failed emp=%s day=%s: %s",
                    emp_id,
                    day,
                    exc,
                )
                summary["errors"].append(f"rebuild {emp_id}/{day}: {exc}")

        summary["unmatched_codes"] = sorted(unmatched)[:50]
        if max_watermark:
            cursors.set_cursor(tenant_id, "punches", max_watermark)

        if summary["errors"] and summary["created"] == 0 and summary["existing"] == 0:
            summary["status"] = "error"
        elif summary["errors"]:
            summary["status"] = "partial"
        return summary

    def _device_map(self, ctx: TenantContext) -> dict[str, HrBiometricDevice]:
        rows = list(
            self._db.scalars(
                select(HrBiometricDevice).where(
                    HrBiometricDevice.tenant_id == ctx.tenant_id,
                    HrBiometricDevice.is_deleted.is_(False),
                    HrBiometricDevice.serial_number.isnot(None),
                )
            ).all()
        )
        out: dict[str, HrBiometricDevice] = {}
        for row in rows:
            serial = str(row.serial_number or "").strip().upper()
            if serial:
                out[serial] = row
        return out

    def _company_branch_map(self, ctx: TenantContext) -> dict[str, tuple[UUID, UUID]]:
        companies = list(
            self._db.scalars(
                select(OrgCompany).where(
                    OrgCompany.tenant_id == ctx.tenant_id,
                    OrgCompany.is_deleted.is_(False),
                )
            ).all()
        )
        out: dict[str, tuple[UUID, UUID]] = {}
        for company in companies:
            branch = self._db.scalar(
                select(OrgBranch)
                .where(
                    OrgBranch.company_id == company.id,
                    OrgBranch.is_deleted.is_(False),
                )
                .order_by(OrgBranch.created_at.asc())
                .limit(1)
            )
            if branch is None:
                continue
            out[str(company.company_code or "").upper()] = (company.id, branch.id)
        return out

    @staticmethod
    def _guess_company_branch(
        employee_code: str,
        company_branch: dict[str, tuple[UUID, UUID]],
    ) -> tuple[UUID | None, UUID | None]:
        code = (employee_code or "").upper()
        for prefix, company_code in _PREFIX_COMPANY.items():
            if code.startswith(prefix):
                hit = company_branch.get(company_code)
                if hit:
                    return hit
        for fallback in ("CACHETECH", "DEMOCO", "ENT-001"):
            hit = company_branch.get(fallback)
            if hit:
                return hit
        if company_branch:
            return next(iter(company_branch.values()))
        return None, None
