"""Payable / receivable obligations raised from procurement GRNs and customer deliveries."""

from datetime import date
from decimal import Decimal
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from database.session import get_db
from modules.finance.obligation_schemas import (
    ObligationRowResponse,
    ObligationSummaryResponse,
    PartyDetailResponse,
    PartySummaryResponse,
    SettlementResponse,
)
from modules.finance.service.obligations_service import ObligationsService
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse
from shared.upload_safety import content_disposition_type

obligations_router = APIRouter(prefix="/obligations", tags=["Finance - Obligations"])

# The combined views expose both sides, so they need both permissions.
_REQUIRE_AR = Depends(require_permission("finance.ar:read"))
_REQUIRE_AP = Depends(require_permission("finance.ap:read"))

# Proof-of-payment uploads are read fully into memory; keep them modest.
_MAX_PROOF_BYTES = 15 * 1024 * 1024


async def _read_proof(file: UploadFile) -> bytes:
    raw = await file.read()
    if not raw:
        raise ValidationException("A supporting document is required")
    if len(raw) > _MAX_PROOF_BYTES:
        raise ValidationException("The document is too large (15 MB maximum)")
    return raw


def _document_response(download: tuple) -> Response:
    path, file_name, content_type, content = download
    if content is None:
        assert path is not None
        content = path.read_bytes()
    headers = {
        "Content-Disposition": f'{content_disposition_type(file_name, content_type)}; filename="{file_name}"',
        "Content-Length": str(len(content)),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    }
    return Response(
        content=content, media_type=content_type or "application/octet-stream", headers=headers
    )


# -- documents ---------------------------------------------------------------
@obligations_router.get("/payables", response_model=APIResponse[list[ObligationRowResponse]])
def list_payables(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
) -> APIResponse[list[ObligationRowResponse]]:
    rows = ObligationsService(db).list_payables(ctx, company_id, as_of=as_of)
    return APIResponse(message="Payables retrieved", data=rows)


@obligations_router.get("/receivables", response_model=APIResponse[list[ObligationRowResponse]])
def list_receivables(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
) -> APIResponse[list[ObligationRowResponse]]:
    rows = ObligationsService(db).list_receivables(ctx, company_id, as_of=as_of)
    return APIResponse(message="Receivables retrieved", data=rows)


@obligations_router.get(
    "/summary",
    response_model=APIResponse[ObligationSummaryResponse],
    dependencies=[_REQUIRE_AR],
)
def obligations_summary(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
) -> APIResponse[ObligationSummaryResponse]:
    data = ObligationsService(db).summary(ctx, company_id, as_of=as_of)
    return APIResponse(message="Obligations summary retrieved", data=data)


@obligations_router.get(
    "/list",
    response_model=APIResponse[list[ObligationRowResponse]],
    dependencies=[_REQUIRE_AR],
)
def list_obligations(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
) -> APIResponse[list[ObligationRowResponse]]:
    rows = ObligationsService(db).list_all(ctx, company_id, as_of=as_of)
    return APIResponse(message="Obligations retrieved", data=rows)


# -- payments to vendors -----------------------------------------------------
@obligations_router.get(
    "/payables/settlements", response_model=APIResponse[list[SettlementResponse]]
)
def list_payment_settlements(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[list[SettlementResponse]]:
    rows = ObligationsService(db).list_settlements(ctx, "payable", company_id)
    return APIResponse(message="Payments retrieved", data=rows)


@obligations_router.post(
    "/payables/{obligation_id}/settlements",
    response_model=APIResponse[ObligationRowResponse],
)
async def record_payment(
    obligation_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:payment"))],
    db: Annotated[Session, Depends(get_db)],
    settled_on: Annotated[date, Form(description="Date the vendor was paid")],
    file: Annotated[UploadFile, File(description="Proof of payment")],
    amount: Annotated[Decimal | None, Form(gt=0)] = None,
    reference: Annotated[str | None, Form(max_length=120)] = None,
    remarks: Annotated[str | None, Form(max_length=2000)] = None,
) -> APIResponse[ObligationRowResponse]:
    raw = await _read_proof(file)
    row = ObligationsService(db).record_settlement(
        ctx,
        "payable",
        obligation_id,
        amount=amount,
        settled_on=settled_on,
        reference=reference,
        remarks=remarks,
        file_name=file.filename or "payment-proof",
        content=raw,
        content_type=file.content_type,
    )
    db.commit()
    return APIResponse(message="Payment recorded", data=row)


@obligations_router.get("/payables/settlements/{settlement_id}/document")
def download_payment_document(
    settlement_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    return _document_response(
        ObligationsService(db).resolve_document(ctx, "payable", settlement_id)
    )


# -- receipts from customers -------------------------------------------------
@obligations_router.get(
    "/receivables/settlements", response_model=APIResponse[list[SettlementResponse]]
)
def list_receipt_settlements(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[list[SettlementResponse]]:
    rows = ObligationsService(db).list_settlements(ctx, "receivable", company_id)
    return APIResponse(message="Receipts retrieved", data=rows)


@obligations_router.post(
    "/receivables/{obligation_id}/settlements",
    response_model=APIResponse[ObligationRowResponse],
)
async def record_receipt(
    obligation_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:payment"))],
    db: Annotated[Session, Depends(get_db)],
    settled_on: Annotated[date, Form(description="Date the customer's money was received")],
    file: Annotated[UploadFile, File(description="Proof of receipt")],
    amount: Annotated[Decimal | None, Form(gt=0)] = None,
    reference: Annotated[str | None, Form(max_length=120)] = None,
    remarks: Annotated[str | None, Form(max_length=2000)] = None,
) -> APIResponse[ObligationRowResponse]:
    raw = await _read_proof(file)
    row = ObligationsService(db).record_settlement(
        ctx,
        "receivable",
        obligation_id,
        amount=amount,
        settled_on=settled_on,
        reference=reference,
        remarks=remarks,
        file_name=file.filename or "receipt-proof",
        content=raw,
        content_type=file.content_type,
    )
    db.commit()
    return APIResponse(message="Receipt recorded", data=row)


@obligations_router.get("/receivables/settlements/{settlement_id}/document")
def download_receipt_document(
    settlement_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    return _document_response(
        ObligationsService(db).resolve_document(ctx, "receivable", settlement_id)
    )


# -- customers and vendors ---------------------------------------------------
@obligations_router.get("/customers", response_model=APIResponse[list[PartySummaryResponse]])
def list_customers(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[list[PartySummaryResponse]]:
    rows = ObligationsService(db).list_parties(ctx, "customer", company_id)
    return APIResponse(message="Customers retrieved", data=rows)


@obligations_router.get("/customers/{key}", response_model=APIResponse[PartyDetailResponse])
def get_customer(
    key: str,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[PartyDetailResponse]:
    data = ObligationsService(db).party_detail(ctx, "customer", key, company_id)
    return APIResponse(message="Customer retrieved", data=data)


@obligations_router.get("/vendors", response_model=APIResponse[list[PartySummaryResponse]])
def list_vendors(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[list[PartySummaryResponse]]:
    rows = ObligationsService(db).list_parties(ctx, "vendor", company_id)
    return APIResponse(message="Vendors retrieved", data=rows)


@obligations_router.get("/vendors/{key}", response_model=APIResponse[PartyDetailResponse])
def get_vendor(
    key: str,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[PartyDetailResponse]:
    data = ObligationsService(db).party_detail(ctx, "vendor", key, company_id)
    return APIResponse(message="Vendor retrieved", data=data)
