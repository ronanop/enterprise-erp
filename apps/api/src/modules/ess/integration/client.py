"""HTTP client for remote ESS Integration API."""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import urljoin

import httpx

from core.config import settings

logger = logging.getLogger(__name__)

_TIMEOUT = httpx.Timeout(20.0, connect=8.0)


class EssIntegrationClientError(RuntimeError):
    pass


def _normalize_base(url: str) -> str:
    return (url or "").rstrip("/") + "/"


def extract_rows(payload: Any) -> list[dict[str, Any]]:
    """Defensively extract row dicts from common APIResponse / pagination shapes."""
    if payload is None:
        return []
    if isinstance(payload, list):
        return [r for r in payload if isinstance(r, dict)]
    if not isinstance(payload, dict):
        return []

    # APIResponse envelope
    data = payload.get("data", payload)
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if not isinstance(data, dict):
        return []

    for key in ("rows", "items", "results", "records"):
        nested = data.get(key)
        if isinstance(nested, list):
            return [r for r in nested if isinstance(r, dict)]

    # Single object mistaken for page
    if any(k in data for k in ("employee_code", "attendance_date", "document_number")):
        return [data]
    return []


def extract_total(payload: Any, *, fallback_len: int) -> int | None:
    if not isinstance(payload, dict):
        return None
    data = payload.get("data", payload)
    if isinstance(data, dict):
        for key in ("total", "total_count", "count"):
            if key in data and data[key] is not None:
                try:
                    return int(data[key])
                except (TypeError, ValueError):
                    pass
    for key in ("total", "total_count"):
        if key in payload and payload[key] is not None:
            try:
                return int(payload[key])
            except (TypeError, ValueError):
                pass
    return fallback_len if fallback_len else None


class EssIntegrationClient:
    def __init__(
        self,
        *,
        base_url: str | None = None,
        api_key: str | None = None,
        tenant_id: str | None = None,
        page_size: int | None = None,
        timeout: httpx.Timeout | None = None,
    ) -> None:
        self.base_url = _normalize_base(base_url or settings.ess_integration_base_url)
        self.api_key = (api_key if api_key is not None else settings.ess_integration_api_key) or ""
        self.tenant_id = (
            tenant_id if tenant_id is not None else settings.ess_integration_tenant_id
        ) or ""
        size = page_size if page_size is not None else settings.ess_integration_page_size
        self.page_size = max(1, min(int(size or 200), 500))
        self._timeout = timeout or _TIMEOUT
        self.verify_ssl = bool(settings.ess_integration_ssl_verify)

    def _headers(self) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "X-ESS-Integration-Key": self.api_key,
            "X-Tenant-Id": self.tenant_id,
        }

    def _url(self, path: str) -> str:
        rel = path.lstrip("/")
        return urljoin(self.base_url, rel)

    def get_json(self, path: str, *, params: dict[str, Any] | None = None) -> Any:
        if not self.base_url.strip("/") or not self.api_key or not self.tenant_id:
            raise EssIntegrationClientError(
                "ESS integration base URL, API key, and tenant id are required"
            )
        if self.api_key.strip() in {"", "<paste-key-from-create-or-vault>"}:
            raise EssIntegrationClientError(
                "ESS_INTEGRATION_API_KEY is still a placeholder — paste the real key"
            )
        url = self._url(path)
        try:
            with httpx.Client(
                timeout=self._timeout,
                follow_redirects=True,
                verify=self.verify_ssl,
            ) as client:
                resp = client.get(url, headers=self._headers(), params=params or {})
        except httpx.HTTPError as exc:
            raise EssIntegrationClientError(f"HTTP error calling {url}: {exc}") from exc
        if resp.status_code >= 400:
            raise EssIntegrationClientError(
                f"{url} returned {resp.status_code}: {resp.text[:300]}"
            )
        try:
            return resp.json()
        except ValueError as exc:
            raise EssIntegrationClientError(f"Invalid JSON from {url}") from exc

    def health(self) -> dict[str, Any]:
        payload = self.get_json("health")
        if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
            return payload["data"]
        return payload if isinstance(payload, dict) else {"raw": payload}

    def iter_resource_pages(
        self,
        resource_path: str,
        *,
        updated_since: str | None = None,
        from_date: str | None = None,
        to_date: str | None = None,
        max_pages: int = 50,
    ):
        """Yield (page_number, rows) until a short page or empty result."""
        page = 1
        while page <= max_pages:
            params: dict[str, Any] = {
                "page": page,
                "page_size": self.page_size,
            }
            if updated_since:
                params["updated_since"] = updated_since
            if from_date:
                params["from_date"] = from_date
            if to_date:
                params["to_date"] = to_date
            payload = self.get_json(resource_path, params=params)
            rows = extract_rows(payload)
            yield page, rows
            if len(rows) < self.page_size:
                break
            page += 1

    def fetch_all(
        self,
        resource_path: str,
        *,
        updated_since: str | None = None,
        from_date: str | None = None,
        to_date: str | None = None,
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for _, rows in self.iter_resource_pages(
            resource_path,
            updated_since=updated_since,
            from_date=from_date,
            to_date=to_date,
        ):
            out.extend(rows)
        return out
