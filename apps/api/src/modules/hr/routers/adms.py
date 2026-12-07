"""ZKTeco ADMS / iClock push endpoints (device → HRMS, no JWT)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.orm import Session

from modules.hr.dependencies import get_db
from modules.hr.service.compoff_bio_service import BiometricDeviceService


def _sn(serial: str | None) -> str:
    return (serial or "").strip()


async def _iclock_cdata_post(
    request: Request,
    db: Session,
    *,
    serial: str,
    table: str | None,
    stamp: str | None,
) -> Response:
    svc = BiometricDeviceService(db)
    table_name = (table or "").strip().upper()
    raw = (await request.body()).decode("utf-8", errors="ignore")
    if table_name in {"ATTLOG", "ATTITUDE", ""} and raw.strip():
        result = svc.adms_ingest_attlog(
            serial_number=serial,
            body=raw,
            stamp=stamp,
        )
        return Response(content=result, media_type="text/plain")

    if table_name in {"OPERLOG", "OPTIONS"}:
        return Response(content="OK", media_type="text/plain")

    return Response(content="OK", media_type="text/plain")


def build_adms_router(*, operation_id_prefix: str) -> APIRouter:
    """ADMS routes mounted at /iclock and /api/v1/iclock need distinct OpenAPI ids."""
    router = APIRouter(tags=["HR - ADMS / iClock"])

    @router.get(
        "/cdata",
        operation_id=f"{operation_id_prefix}_cdata_get",
    )
    def iclock_cdata_get(
        db: Annotated[Session, Depends(get_db)],
        SN: Annotated[str | None, Query()] = None,
        sn: Annotated[str | None, Query()] = None,
        options: Annotated[str | None, Query()] = None,
    ) -> Response:
        """ZK handshake (GET options=all)."""
        _ = options
        serial = _sn(SN or sn)
        body = BiometricDeviceService(db).adms_handshake(serial)
        return Response(content=body, media_type="text/plain")

    @router.post(
        "/cdata",
        operation_id=f"{operation_id_prefix}_cdata_post",
    )
    async def iclock_cdata_post(
        request: Request,
        db: Annotated[Session, Depends(get_db)],
        SN: Annotated[str | None, Query()] = None,
        sn: Annotated[str | None, Query()] = None,
        table: Annotated[str | None, Query()] = None,
        Stamp: Annotated[str | None, Query()] = None,
        stamp: Annotated[str | None, Query()] = None,
    ) -> Response:
        """Attendance push (POST table=ATTLOG)."""
        return await _iclock_cdata_post(
            request,
            db,
            serial=_sn(SN or sn),
            table=table,
            stamp=Stamp or stamp,
        )

    @router.get(
        "/getrequest",
        operation_id=f"{operation_id_prefix}_getrequest",
    )
    def iclock_getrequest(
        db: Annotated[Session, Depends(get_db)],
        SN: Annotated[str | None, Query()] = None,
        sn: Annotated[str | None, Query()] = None,
    ) -> Response:
        """Device command poll — return OK (no remote commands queued)."""
        body = BiometricDeviceService(db).adms_getrequest(_sn(SN or sn))
        return Response(content=body, media_type="text/plain")

    @router.get(
        "/ping",
        operation_id=f"{operation_id_prefix}_ping",
    )
    def iclock_ping() -> Response:
        """Simple reachability check for ops / firewall tests."""
        return Response(content="OK", media_type="text/plain")

    return router


# Back-compat for imports/tests expecting a single router instance.
adms_router = build_adms_router(operation_id_prefix="iclock")
