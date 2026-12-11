"""External Asset API -> local store (Superadmin > Asset Data).

Fetches asset assignments from the external asset system (ASSET_API_*
settings), upserts them into hr_asset_sync_item, and serves the stored
rows for browsing by employee code. Every fetch is recorded as a sync run
so the panel can show whether data is actually coming through.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from core.config import settings
from core.exceptions import AppException
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.asset_sync import HrAssetSyncItem, HrAssetSyncRun

_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
_MAX_PAGES = 200


class AssetApiError(RuntimeError):
    pass


def _host_only(url: str) -> str:
    text = (url or "").strip()
    if not text:
        return ""
    try:
        parsed = urlparse(text if "://" in text else f"https://{text}")
        return parsed.netloc or parsed.path or text
    except Exception:
        return text


def parse_asset_page(payload: Any) -> tuple[list[dict], int | None]:
    """Extract (items, total) from the external API envelope.

    Supports {success, data:{items,total,page,page_size}}, data-as-list,
    and bare lists — the shapes asset systems commonly return.
    """
    if payload is None:
        return [], None
    if isinstance(payload, list):
        return [r for r in payload if isinstance(r, dict)], None
    if not isinstance(payload, dict):
        return [], None
    if payload.get("success") is False:
        raise AssetApiError(str(payload.get("message") or "Asset API returned success=false"))
    data = payload.get("data", payload)
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)], None
    if not isinstance(data, dict):
        return [], None
    items: list[dict] = []
    for key in ("items", "rows", "results", "records"):
        nested = data.get(key)
        if isinstance(nested, list):
            items = [r for r in nested if isinstance(r, dict)]
            break
    total: int | None = None
    for key in ("total", "total_count", "count"):
        if data.get(key) is not None:
            try:
                total = int(data[key])
                break
            except (TypeError, ValueError):
                pass
    return items, total


def normalize_asset_row(row: dict) -> dict[str, str | None] | None:
    """Map one external asset row to stored fields; None when unusable."""
    code = str(row.get("employee_code") or "").strip()
    name = str(row.get("asset_name") or row.get("name") or "").strip()
    if not code or not name:
        return None
    serial = str(row.get("serial_number") or row.get("serial") or "").strip() or None
    config = str(row.get("configuration") or row.get("config") or "").strip() or None
    external_key = serial or f"{code}|{name}|{config or ''}"
    return {
        "external_key": external_key[:255],
        "employee_code": code,
        "asset_name": name,
        "serial_number": serial,
        "configuration": config,
    }


def _fetch_all_assets() -> list[dict]:
    base = (settings.asset_api_base_url or "").strip()
    if not base:
        raise AssetApiError(
            "Asset API is not configured — set ASSET_API_BASE_URL (and ASSET_API_KEY) in .env"
        )
    path = (settings.asset_api_path or "/api/v1/assets").strip() or "/api/v1/assets"
    url = urljoin(base.rstrip("/") + "/", path.lstrip("/"))
    headers = {"Accept": "application/json"}
    key = (settings.asset_api_key or "").strip()
    if key:
        headers[(settings.asset_api_key_header or "X-API-Key").strip() or "X-API-Key"] = key
    tenant = (settings.asset_api_tenant_id or "").strip()
    if tenant:
        headers["X-Tenant-Id"] = tenant
    page_size = max(1, min(int(settings.asset_api_page_size or 100), 500))

    rows: list[dict] = []
    total: int | None = None
    page = 1
    with httpx.Client(
        timeout=_TIMEOUT, follow_redirects=True, verify=bool(settings.asset_api_ssl_verify)
    ) as client:
        while page <= _MAX_PAGES:
            try:
                resp = client.get(url, headers=headers, params={"page": page, "page_size": page_size})
            except httpx.HTTPError as exc:
                raise AssetApiError(f"Could not reach asset API ({_host_only(base)}): {exc}") from exc
            if resp.status_code >= 400:
                detail = (resp.text or "")[:300]
                if resp.status_code in (401, 403) and (
                    "authentication token" in detail.lower()
                    or "unauthorized" in detail.lower()
                    or "missing" in detail.lower()
                ):
                    raise AssetApiError(
                        "ERP Asset Integration rejected the request (HTTP "
                        f"{resp.status_code}). Health accepts X-Asset-Integration-Key, "
                        "but the assets list path still requires a user JWT. "
                        "On the ERP laptop, expose GET "
                        f"{path} (or a list subpath) with X-Asset-Integration-Key + "
                        "X-Tenant-Id auth — same as /health. "
                        f"ERP said: {detail}"
                    )
                raise AssetApiError(f"Asset API returned {resp.status_code}: {detail}")
            try:
                payload = resp.json()
            except ValueError as exc:
                raise AssetApiError("Asset API returned invalid JSON") from exc
            items, page_total = parse_asset_page(payload)
            if page_total is not None:
                total = page_total
            rows.extend(items)
            if not items or len(items) < page_size or (total is not None and len(rows) >= total):
                break
            page += 1
    return rows


class AssetDataService:
    def __init__(self, db: Session) -> None:
        self._db = db

    # -- status ---------------------------------------------------------
    def status(self, ctx: TenantContext) -> dict:
        last_run = self._db.scalar(
            select(HrAssetSyncRun)
            .where(
                HrAssetSyncRun.tenant_id == ctx.tenant_id,
                HrAssetSyncRun.is_deleted.is_(False),
            )
            .order_by(HrAssetSyncRun.created_at.desc())
        )
        active = HrAssetSyncItem.is_active.is_(True)
        total_assets = int(
            self._db.scalar(
                select(func.count(HrAssetSyncItem.id)).where(
                    HrAssetSyncItem.tenant_id == ctx.tenant_id,
                    HrAssetSyncItem.is_deleted.is_(False),
                    active,
                )
            )
            or 0
        )
        employees_covered = int(
            self._db.scalar(
                select(func.count(func.distinct(HrAssetSyncItem.employee_code))).where(
                    HrAssetSyncItem.tenant_id == ctx.tenant_id,
                    HrAssetSyncItem.is_deleted.is_(False),
                    active,
                )
            )
            or 0
        )
        configured = bool((settings.asset_api_base_url or "").strip())
        if not configured:
            status = "not_configured"
        elif last_run is None:
            status = "never_synced"
        elif last_run.status == "success":
            status = "ok"
        elif last_run.status == "running":
            status = "running"
        else:
            status = "failed"
        return {
            "configured": configured,
            "source_host": _host_only(settings.asset_api_base_url) or None,
            "asset_path": (settings.asset_api_path or "").strip() or None,
            "status": status,
            "total_assets": total_assets,
            "employees_covered": employees_covered,
            "last_run": self._run_record(last_run) if last_run else None,
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }

    # -- sync -----------------------------------------------------------
    def sync(self, ctx: TenantContext) -> dict:
        now = datetime.now(timezone.utc)
        run = HrAssetSyncRun(
            tenant_id=ctx.tenant_id,
            status="running",
            source_host=_host_only(settings.asset_api_base_url) or None,
            started_at=now,
            created_at=now,
            updated_at=now,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._db.add(run)
        self._db.commit()

        try:
            raw_rows = _fetch_all_assets()
        except AssetApiError as exc:
            run.status = "failed"
            run.error = str(exc)[:1000]
            run.finished_at = datetime.now(timezone.utc)
            run.updated_at = run.finished_at
            self._db.commit()
            raise AppException(str(exc)) from exc

        normalized = [n for n in (normalize_asset_row(r) for r in raw_rows) if n]
        seen_at = datetime.now(timezone.utc)
        existing = {
            item.external_key: item
            for item in self._db.scalars(
                select(HrAssetSyncItem).where(
                    HrAssetSyncItem.tenant_id == ctx.tenant_id,
                    HrAssetSyncItem.is_deleted.is_(False),
                )
            ).all()
        }
        created = updated = 0
        seen_keys: set[str] = set()
        raw_by_key: dict[str, dict] = {}
        for raw in raw_rows:
            norm = normalize_asset_row(raw)
            if norm is None:
                continue
            raw_by_key[norm["external_key"]] = raw
        for norm in normalized:
            key = norm["external_key"]
            seen_keys.add(key)
            item = existing.get(key)
            if item is None:
                self._db.add(
                    HrAssetSyncItem(
                        tenant_id=ctx.tenant_id,
                        external_key=key,
                        employee_code=norm["employee_code"],
                        asset_name=norm["asset_name"],
                        serial_number=norm["serial_number"],
                        configuration=norm["configuration"],
                        is_active=True,
                        last_seen_at=seen_at,
                        last_sync_run_id=run.id,
                        raw_json=raw_by_key.get(key),
                        created_at=seen_at,
                        updated_at=seen_at,
                        created_by=ctx.user_id,
                        updated_by=ctx.user_id,
                    )
                )
                created += 1
            else:
                changed = (
                    item.employee_code != norm["employee_code"]
                    or item.asset_name != norm["asset_name"]
                    or item.serial_number != norm["serial_number"]
                    or item.configuration != norm["configuration"]
                    or not item.is_active
                )
                item.employee_code = norm["employee_code"]
                item.asset_name = norm["asset_name"]
                item.serial_number = norm["serial_number"]
                item.configuration = norm["configuration"]
                item.is_active = True
                item.last_seen_at = seen_at
                item.last_sync_run_id = run.id
                item.raw_json = raw_by_key.get(key)
                item.updated_at = seen_at
                item.updated_by = ctx.user_id
                if changed:
                    updated += 1
        removed = 0
        for key, item in existing.items():
            if key not in seen_keys and item.is_active:
                item.is_active = False
                item.updated_at = seen_at
                item.updated_by = ctx.user_id
                removed += 1

        run.status = "success"
        run.fetched_count = len(normalized)
        run.created_count = created
        run.updated_count = updated
        run.removed_count = removed
        run.finished_at = seen_at
        run.updated_at = seen_at
        self._db.commit()
        return self._run_record(run)

    # -- browse ---------------------------------------------------------
    def list_assets(
        self,
        ctx: TenantContext,
        *,
        employee_code: str | None = None,
        search: str | None = None,
        active_only: bool = True,
        page: int = 1,
        page_size: int = 50,
    ) -> dict:
        stmt = select(HrAssetSyncItem).where(
            HrAssetSyncItem.tenant_id == ctx.tenant_id,
            HrAssetSyncItem.is_deleted.is_(False),
        )
        if active_only:
            stmt = stmt.where(HrAssetSyncItem.is_active.is_(True))
        if employee_code and employee_code.strip():
            stmt = stmt.where(
                func.upper(HrAssetSyncItem.employee_code) == employee_code.strip().upper()
            )
        if search and search.strip():
            like = f"%{search.strip()}%"
            stmt = stmt.where(
                or_(
                    HrAssetSyncItem.employee_code.ilike(like),
                    HrAssetSyncItem.asset_name.ilike(like),
                    HrAssetSyncItem.serial_number.ilike(like),
                    HrAssetSyncItem.configuration.ilike(like),
                )
            )
        stmt = stmt.order_by(HrAssetSyncItem.employee_code.asc(), HrAssetSyncItem.asset_name.asc())
        rows = list(self._db.scalars(stmt).all())
        total = len(rows)
        start = max(0, (page - 1) * page_size)
        page_rows = rows[start : start + page_size]
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "rows": [
                {
                    "id": r.id,
                    "employee_code": r.employee_code,
                    "asset_name": r.asset_name,
                    "serial_number": r.serial_number,
                    "configuration": r.configuration,
                    "is_active": bool(r.is_active),
                    "last_seen_at": r.last_seen_at,
                }
                for r in page_rows
            ],
        }

    @staticmethod
    def _run_record(run: HrAssetSyncRun) -> dict:
        return {
            "id": run.id,
            "status": run.status,
            "source_host": run.source_host,
            "fetched_count": int(run.fetched_count or 0),
            "created_count": int(run.created_count or 0),
            "updated_count": int(run.updated_count or 0),
            "removed_count": int(run.removed_count or 0),
            "error": run.error,
            "started_at": run.started_at,
            "finished_at": run.finished_at,
        }
