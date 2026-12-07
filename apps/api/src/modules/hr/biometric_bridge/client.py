"""HTTP client for the external biometric punches bridge."""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import urljoin

import httpx

from core.config import settings

logger = logging.getLogger(__name__)

_TIMEOUT = httpx.Timeout(25.0, connect=8.0)


class BiometricBridgeClientError(RuntimeError):
    pass


def _normalize_base(url: str) -> str:
    return (url or "").rstrip("/") + "/"


def extract_items(payload: Any) -> list[dict[str, Any]]:
    if payload is None:
        return []
    if isinstance(payload, list):
        return [r for r in payload if isinstance(r, dict)]
    if not isinstance(payload, dict):
        return []
    data = payload.get("data", payload)
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for key in ("items", "rows", "results", "records", "punches"):
            nested = data.get(key)
            if isinstance(nested, list):
                return [r for r in nested if isinstance(r, dict)]
    for key in ("items", "rows", "results", "records", "punches"):
        nested = payload.get(key)
        if isinstance(nested, list):
            return [r for r in nested if isinstance(r, dict)]
    return []


def extract_total(payload: Any, *, fallback: int) -> int:
    if not isinstance(payload, dict):
        return fallback
    for key in ("total", "total_count", "count"):
        if payload.get(key) is not None:
            try:
                return int(payload[key])
            except (TypeError, ValueError):
                pass
    data = payload.get("data")
    if isinstance(data, dict):
        for key in ("total", "total_count", "count"):
            if data.get(key) is not None:
                try:
                    return int(data[key])
                except (TypeError, ValueError):
                    pass
    return fallback


class BiometricBridgeClient:
    def __init__(
        self,
        *,
        base_url: str | None = None,
        api_key: str | None = None,
        page_size: int | None = None,
        timeout: httpx.Timeout | None = None,
    ) -> None:
        self.base_url = _normalize_base(base_url or settings.biometric_bridge_base_url)
        self.api_key = (
            api_key if api_key is not None else settings.biometric_bridge_api_key
        ) or ""
        header_name = (settings.biometric_bridge_api_key_header or "X-API-Key").strip()
        self.api_key_header = header_name or "X-API-Key"
        size = page_size if page_size is not None else settings.biometric_bridge_page_size
        self.page_size = max(1, min(int(size or 200), 500))
        self._timeout = timeout or _TIMEOUT
        self.verify_ssl = bool(settings.biometric_bridge_ssl_verify)
        self.live_path = (settings.biometric_bridge_live_path or "").strip().lstrip("/")
        self.punches_path = (settings.biometric_bridge_punches_path or "").strip().lstrip("/")
        self.health_path = (settings.biometric_bridge_health_path or "health").strip().lstrip("/")

    def _headers(self) -> dict[str, str]:
        return {
            "Accept": "application/json",
            self.api_key_header: self.api_key,
        }

    def _url(self, path: str) -> str:
        return urljoin(self.base_url, path.lstrip("/"))

    def get_json(self, path: str, *, params: dict[str, Any] | None = None) -> Any:
        if not self.base_url.strip("/") or not self.api_key.strip():
            raise BiometricBridgeClientError(
                "Biometric bridge base URL and API key are required"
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
            raise BiometricBridgeClientError(f"HTTP error calling {url}: {exc}") from exc
        if resp.status_code >= 400:
            raise BiometricBridgeClientError(
                f"{url} returned {resp.status_code}: {resp.text[:300]}"
            )
        try:
            return resp.json()
        except ValueError as exc:
            raise BiometricBridgeClientError(f"Invalid JSON from {url}") from exc

    def health(self) -> dict[str, Any]:
        payload = self.get_json(self.health_path or "health")
        if isinstance(payload, dict):
            return payload
        return {"raw": payload}

    def fetch_live(self) -> list[dict[str, Any]]:
        path = self.live_path or "api/v1/integrations/punches/live"
        return extract_items(self.get_json(path))

    def fetch_punches(
        self,
        *,
        since: str | None = None,
        max_pages: int = 100,
    ) -> list[dict[str, Any]]:
        path = self.punches_path or "api/v1/integrations/punches"
        out: list[dict[str, Any]] = []
        page = 1
        while page <= max_pages:
            params: dict[str, Any] = {
                "page": page,
                "page_size": self.page_size,
            }
            if since:
                params["since"] = since
            payload = self.get_json(path, params=params)
            rows = extract_items(payload)
            out.extend(rows)
            total = extract_total(payload, fallback=len(out))
            if len(rows) < self.page_size or len(out) >= total:
                break
            page += 1
        return out
