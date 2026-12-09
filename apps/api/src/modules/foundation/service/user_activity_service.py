"""ERP Users — unique sign-in + module assignment usage report."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from io import BytesIO
from uuid import UUID

from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.audit_repository import AuditRepository
from modules.foundation.repository.session_repository import SessionRepository
from modules.foundation.repository.user_module_repository import UserModuleRepository
from modules.foundation.repository.user_repository import UserRepository

# Match audit.login ↔ sec_session when channel was not yet written on the event.
_SESSION_MATCH_SECONDS = 8.0


def _as_utc_start(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=timezone.utc)


def _as_utc_end(day: date) -> datetime:
    return datetime.combine(day, time.max, tzinfo=timezone.utc)


def _infer_channel_from_ua(user_agent: str | None) -> str:
    """Best-effort ERP vs ESS split for historical (untagged) login audits.

    ESS = employee app (native) + ESS PWA/mobile browsers.
    ERP = desktop admin browsers and local tooling.
    """
    if not user_agent:
        return "unknown"
    ua = user_agent.strip().lower()
    if not ua:
        return "unknown"

    # Explicit ESS / employee clients (native store + Expo).
    if any(
        marker in ua
        for marker in (
            "iconnect",
            "employeeapp",
            "okhttp",
            "expo",
            "reactnative",
        )
    ):
        return "ess"

    # Local / automation against ERP APIs.
    if any(
        marker in ua
        for marker in (
            "curl/",
            "windowspowershell",
            "cursor/",
            "electron",
            "postman",
            "python-requests",
            "httpie",
        )
    ):
        return "erp"

    # Mobile browsers → ESS PWA (ERP admin is desktop-first).
    if any(
        marker in ua
        for marker in (
            "mobile",
            "android",
            "iphone",
            "ipad",
            "ipod",
            "webos",
            "blackberry",
        )
    ):
        return "ess"

    # Desktop browsers → ERP web.
    if any(
        marker in ua
        for marker in (
            "windows nt",
            "macintosh",
            "x11",
            "cros",
            "linux",
        )
    ):
        return "erp"

    return "unknown"


def _channel_of(details: dict | None, *, matched_ua: str | None = None) -> str:
    if isinstance(details, dict):
        raw = str(details.get("channel") or "").strip().lower()
        if raw in {"erp", "ess"}:
            return raw
        ua_in_details = details.get("user_agent")
        if isinstance(ua_in_details, str) and ua_in_details.strip():
            inferred = _infer_channel_from_ua(ua_in_details)
            if inferred in {"erp", "ess"}:
                return inferred
    return _infer_channel_from_ua(matched_ua)


@dataclass(frozen=True)
class UserActivityRow:
    user_id: UUID
    email: str
    display_name: str
    status: str
    user_type: str
    last_login_at: datetime | None
    module_keys: list[str]
    module_count: int
    signed_in_in_period: bool
    login_count: int
    erp_login_count: int
    ess_login_count: int
    unknown_login_count: int
    first_login_in_period: datetime | None
    last_login_in_period: datetime | None


@dataclass(frozen=True)
class UserActivityReport:
    items: list[UserActivityRow]
    total: int
    signed_in_count: int
    not_signed_in_count: int
    from_date: date
    to_date: date


class UserActivityService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._users = UserRepository(db)
        self._modules = UserModuleRepository(db)
        self._audit = AuditRepository(db)
        self._sessions = SessionRepository(db)

    def report(
        self,
        ctx: TenantContext,
        *,
        from_date: date,
        to_date: date,
        signed_in: str | None = None,
        channel: str | None = None,
        status: str | None = None,
        q: str | None = None,
        module_key: str | None = None,
        sort_by: str = "name",
        sort_dir: str = "asc",
        page: int = 1,
        page_size: int = 50,
    ) -> UserActivityReport:
        if to_date < from_date:
            from_date, to_date = to_date, from_date

        rows = self._build_rows(
            tenant_id=ctx.tenant_id,
            from_date=from_date,
            to_date=to_date,
            channel=channel,
        )
        filtered = self._filter_rows(
            rows,
            signed_in=signed_in,
            status=status,
            q=q,
            module_key=module_key,
        )
        sorted_rows = self._sort_rows(filtered, sort_by=sort_by, sort_dir=sort_dir)

        signed_in_count = sum(1 for r in filtered if r.signed_in_in_period)
        not_signed_in_count = len(filtered) - signed_in_count

        page = max(1, page)
        page_size = min(500, max(1, page_size))
        start = (page - 1) * page_size
        page_items = sorted_rows[start : start + page_size]

        return UserActivityReport(
            items=page_items,
            total=len(sorted_rows),
            signed_in_count=signed_in_count,
            not_signed_in_count=not_signed_in_count,
            from_date=from_date,
            to_date=to_date,
        )

    def export_xlsx(
        self,
        ctx: TenantContext,
        *,
        from_date: date,
        to_date: date,
        signed_in: str | None = None,
        channel: str | None = None,
        status: str | None = None,
        q: str | None = None,
        module_key: str | None = None,
        sort_by: str = "name",
        sort_dir: str = "asc",
    ) -> bytes:
        from openpyxl import Workbook

        report = self.report(
            ctx,
            from_date=from_date,
            to_date=to_date,
            signed_in=signed_in,
            channel=channel,
            status=status,
            q=q,
            module_key=module_key,
            sort_by=sort_by,
            sort_dir=sort_dir,
            page=1,
            page_size=100_000,
        )
        wb = Workbook()
        ws = wb.active
        ws.title = "ERP Users"
        ws.append(
            [
                "Display Name",
                "Email",
                "Status",
                "User Type",
                "Assigned Modules",
                "Module Count",
                "Last Login (UTC)",
                "Signed In (Period)",
                "Login Count",
                "ERP Logins",
                "ESS Logins",
                "Unknown Channel Logins",
                "First Login In Period (UTC)",
                "Last Login In Period (UTC)",
            ]
        )
        for row in report.items:
            ws.append(
                [
                    row.display_name,
                    row.email,
                    row.status,
                    row.user_type,
                    ", ".join(row.module_keys),
                    row.module_count,
                    row.last_login_at.isoformat() if row.last_login_at else "",
                    "Yes" if row.signed_in_in_period else "No",
                    row.login_count,
                    row.erp_login_count,
                    row.ess_login_count,
                    row.unknown_login_count,
                    (row.first_login_in_period.isoformat() if row.first_login_in_period else ""),
                    (row.last_login_in_period.isoformat() if row.last_login_in_period else ""),
                ]
            )
        buf = BytesIO()
        wb.save(buf)
        return buf.getvalue()

    def _session_ua_index(
        self,
        *,
        tenant_id: UUID,
        from_at: datetime,
        to_at: datetime,
    ) -> dict[UUID, list[tuple[datetime, str | None, str | None]]]:
        pad = timedelta(seconds=max(30, int(_SESSION_MATCH_SECONDS) + 5))
        sessions = self._sessions.list_issued_between(
            tenant_id=tenant_id,
            from_at=from_at - pad,
            to_at=to_at + pad,
        )
        by_user: dict[UUID, list[tuple[datetime, str | None, str | None]]] = {}
        for s in sessions:
            by_user.setdefault(s.user_id, []).append((s.issued_at, s.user_agent, s.ip_address))
        return by_user

    @staticmethod
    def _match_session_ua(
        *,
        user_id: UUID,
        when: datetime,
        ip_address: str | None,
        by_user: dict[UUID, list[tuple[datetime, str | None, str | None]]],
    ) -> str | None:
        candidates = by_user.get(user_id) or []
        best_ua: str | None = None
        best_score: tuple[float, int] | None = None
        for issued_at, user_agent, session_ip in candidates:
            delta = abs((issued_at - when).total_seconds())
            if delta > _SESSION_MATCH_SECONDS:
                continue
            ip_bonus = 0 if (ip_address and session_ip and ip_address == session_ip) else 1
            score = (delta, ip_bonus)
            if best_score is None or score < best_score:
                best_score = score
                best_ua = user_agent
        return best_ua

    def _build_rows(
        self,
        *,
        tenant_id: UUID,
        from_date: date,
        to_date: date,
        channel: str | None,
    ) -> list[UserActivityRow]:
        users = self._users.list_users(tenant_id)
        modules_by_user = self._modules.list_grouped_by_user(tenant_id)
        from_at = _as_utc_start(from_date)
        to_at = _as_utc_end(to_date)
        events = self._audit.list_login_events(
            tenant_id=tenant_id,
            from_at=from_at,
            to_at=to_at,
        )
        sessions_by_user = self._session_ua_index(
            tenant_id=tenant_id,
            from_at=from_at,
            to_at=to_at,
        )

        channel_filter = (channel or "all").strip().lower()
        if channel_filter not in {"all", "erp", "ess"}:
            channel_filter = "all"

        stats: dict[UUID, dict] = {}
        for ev in events:
            if ev.user_id is None:
                continue
            matched_ua = self._match_session_ua(
                user_id=ev.user_id,
                when=ev.performed_at,
                ip_address=getattr(ev, "ip_address", None),
                by_user=sessions_by_user,
            )
            ch = _channel_of(ev.details_json, matched_ua=matched_ua)
            if channel_filter == "erp" and ch == "ess":
                continue
            if channel_filter == "ess" and ch != "ess":
                continue
            bucket = stats.setdefault(
                ev.user_id,
                {
                    "count": 0,
                    "erp": 0,
                    "ess": 0,
                    "unknown": 0,
                    "first": None,
                    "last": None,
                },
            )
            bucket["count"] += 1
            bucket[ch] = int(bucket.get(ch, 0)) + 1
            when = ev.performed_at
            if bucket["first"] is None or when < bucket["first"]:
                bucket["first"] = when
            if bucket["last"] is None or when > bucket["last"]:
                bucket["last"] = when

        out: list[UserActivityRow] = []
        for user in users:
            mods = list(modules_by_user.get(user.id, []))
            st = stats.get(user.id)
            login_count = int(st["count"]) if st else 0
            out.append(
                UserActivityRow(
                    user_id=user.id,
                    email=user.email,
                    display_name=user.display_name or user.email,
                    status=user.status,
                    user_type=user.user_type,
                    last_login_at=user.last_login_at,
                    module_keys=mods,
                    module_count=len(mods),
                    signed_in_in_period=login_count > 0,
                    login_count=login_count,
                    erp_login_count=int(st["erp"]) if st else 0,
                    ess_login_count=int(st["ess"]) if st else 0,
                    unknown_login_count=int(st["unknown"]) if st else 0,
                    first_login_in_period=st["first"] if st else None,
                    last_login_in_period=st["last"] if st else None,
                )
            )
        return out

    @staticmethod
    def _filter_rows(
        rows: list[UserActivityRow],
        *,
        signed_in: str | None,
        status: str | None,
        q: str | None,
        module_key: str | None,
    ) -> list[UserActivityRow]:
        signed = (signed_in or "all").strip().lower()
        status_key = (status or "").strip().lower()
        query = (q or "").strip().lower()
        mod = (module_key or "").strip().lower()

        out: list[UserActivityRow] = []
        for row in rows:
            if signed == "yes" and not row.signed_in_in_period:
                continue
            if signed == "no" and row.signed_in_in_period:
                continue
            if status_key and row.status.lower() != status_key:
                continue
            if query and query not in row.email.lower() and query not in row.display_name.lower():
                continue
            if mod and mod not in {m.lower() for m in row.module_keys}:
                continue
            out.append(row)
        return out

    @staticmethod
    def _sort_rows(
        rows: list[UserActivityRow],
        *,
        sort_by: str,
        sort_dir: str,
    ) -> list[UserActivityRow]:
        key = (sort_by or "name").strip().lower()
        reverse = (sort_dir or "asc").strip().lower() == "desc"

        def sort_key(row: UserActivityRow):
            if key == "email":
                return (row.email or "").lower()
            if key == "last_login":
                return row.last_login_at or datetime.min.replace(tzinfo=timezone.utc)
            if key == "login_count":
                return row.login_count
            if key == "module_count":
                return row.module_count
            if key == "status":
                return (row.status or "").lower()
            return (row.display_name or "").lower()

        return sorted(rows, key=sort_key, reverse=reverse)
