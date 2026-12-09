"""Push a silent ESS refresh hint after HRMS webhook applies."""

from __future__ import annotations

import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.models.device_token import NtfDeviceToken
from modules.foundation.models.security import SecUser
from modules.foundation.service.expo_push_client import is_expo_push_token, send_expo_push
from modules.foundation.service.fcm_client import is_fcm_configured, send_fcm_push
from modules.foundation.service.web_push_client import (
    is_web_push_configured,
    is_web_push_subscription,
    send_web_push,
)
from modules.master_data.models.employee import MasterEmployee

logger = logging.getLogger(__name__)

_SCOPE_HREF = {
    "attendance": "/attendance",
    "leave": "/leave",
    "od": "/attendance/on-duty",
    "wfh": "/attendance/wfh",
    "corrections": "/attendance/correction",
    "home": "/",
}


def notify_employee_refresh(
    db: Session,
    *,
    tenant_id: UUID,
    employee_code: str | None,
    title: str,
    body: str,
    scope: str,
) -> int:
    """Best-effort push to the employee's registered devices. Returns sends count."""
    code = (employee_code or "").strip()
    if not code:
        return 0
    emp = db.scalar(
        select(MasterEmployee).where(
            MasterEmployee.tenant_id == tenant_id,
            MasterEmployee.employee_code == code,
            MasterEmployee.is_deleted.is_(False),
        ).limit(1)
    )
    if emp is None:
        return 0
    user = db.scalar(
        select(SecUser).where(
            SecUser.tenant_id == tenant_id,
            SecUser.employee_id == emp.id,
            SecUser.is_deleted.is_(False),
        ).limit(1)
    )
    if user is None:
        return 0
    tokens = list(
        db.scalars(
            select(NtfDeviceToken).where(
                NtfDeviceToken.tenant_id == tenant_id,
                NtfDeviceToken.user_id == user.id,
                NtfDeviceToken.is_deleted.is_(False),
                NtfDeviceToken.is_active.is_(True),
            )
        ).all()
    )
    sent = 0
    href = _SCOPE_HREF.get(scope, "/")
    data = {
        "source": "hrms_webhook",
        "scope": scope,
        "href": href,
        "tag": f"hrms-{scope}",
    }
    for tok in tokens:
        raw = (tok.token or "").strip()
        try:
            if is_web_push_subscription(raw):
                if not is_web_push_configured():
                    continue
                send_web_push(
                    subscription_json=raw,
                    title=title,
                    body=body,
                    data=data,
                )
                sent += 1
            elif is_expo_push_token(raw):
                send_expo_push(token=raw, title=title, body=body, data=data)
                sent += 1
            elif is_fcm_configured():
                send_fcm_push(token=raw, title=title, body=body, data=data)
                sent += 1
        except Exception as exc:  # noqa: BLE001
            logger.warning("hrms realtime push failed user=%s err=%s", user.id, exc)
    return sent
