"""Payable / receivable obligations raised from procurement GRNs and customer deliveries."""

from datetime import date
from decimal import Decimal
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException, ValidationException
from database.session import get_db
from modules.finance.obligation_schemas import (
    ObligationImportRequest,
    ObligationImportResult,
    ObligationResetResult,
    ObligationRowResponse,
    ObligationSummaryResponse,
    PartyDetailResponse,
    PartySummaryResponse,
    SettlementResponse,
)
from modules.finance.service.obligations_import_service import ObligationsImportService
from modules.finance.service.obligations_service import ObligationsService
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.org_data_scope import is_platform_admin
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.service.obligation_settlement_service import SettlementProof
from shared.schemas import APIResponse
from shared.upload_safety import content_disposition_type

obligations_router = APIRouter(prefix="/obligations", tags=["Finance - Obligations"])

# The combined views expose both sides, so they need both permissions.
_REQUIRE_AR = Depends(require_permission("finance.ar:read"))
_REQUIRE_AP = Depends(require_permission("finance.ap:read"))


def _require_obligation_reset_admin(ctx: TenantContext) -> None:
    """Reset is limited to the platform admin account, not every finance user."""
    if is_platform_admin(ctx):
        return
    raise ForbiddenException("Only an admin can reset this data")

# Proof-of-payment uploads are read fully into memory; keep them modest.
_MAX_PROOF_BYTES = 15 * 1024 * 1024
_MAX_PROOF_FILES = 10


async def _read_proof(file: UploadFile) -> bytes:
    raw = await file.read()
    if not raw:
        raise ValidationException("A supporting document is required")
    if len(raw) > _MAX_PROOF_BYTES:
        raise ValidationException("The document is too large (15 MB maximum)")
    return raw


async def _read_proofs(files: list[UploadFile]) -> list[SettlementProof]:
    if not files:
        raise ValidationException("A supporting document is required")
    if len(files) > _MAX_PROOF_FILES:
        raise ValidationException(f"Upload at most {_MAX_PROOF_FILES} documents")
    proofs: list[SettlementProof] = []
    for file in files:
        raw = await _read_proof(file)
        proofs.append(
            SettlementProof(
                file_name=file.filename or "proof",
                content=raw,
                content_type=file.content_type,
            )
        )
    return proofs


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


@obligations_router.post(
    "/payables/import",
    response_model=APIResponse[ObligationImportResult],
)
def import_payables(
    body: ObligationImportRequest,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:payment"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[ObligationImportResult]:
    result = ObligationsImportService(db).import_payables(
        ctx, body.rows, company_id=company_id, row_offset=body.row_offset
    )
    db.commit()
    return APIResponse(
        message="Payables import completed",
        data=ObligationImportResult.model_validate(result),
    )


@obligations_router.post(
    "/payables/reset",
    response_model=APIResponse[ObligationResetResult],
)
def reset_payables(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:payment"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[ObligationResetResult]:
    _require_obligation_reset_admin(ctx)
    result = ObligationsImportService(db).reset_payables(ctx, company_id=company_id)
    db.commit()
    return APIResponse(
        message="Accounts Payable data reset",
        data=ObligationResetResult.model_validate(result),
    )


@obligations_router.get("/receivables", response_model=APIResponse[list[ObligationRowResponse]])
def list_receivables(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
) -> APIResponse[list[ObligationRowResponse]]:
    rows = ObligationsService(db).list_receivables(ctx, company_id, as_of=as_of)
    # Persist invoice-amount backfill from completed Invoice Generation tasks.
    db.commit()
    return APIResponse(message="Receivables retrieved", data=rows)


@obligations_router.post(
    "/receivables/import",
    response_model=APIResponse[ObligationImportResult],
)
def import_receivables(
    body: ObligationImportRequest,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:payment"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[ObligationImportResult]:
    result = ObligationsImportService(db).import_receivables(
        ctx,
        body.rows,
        company_id=company_id,
        row_offset=body.row_offset,
        seen_keys=body.seen_keys,
    )
    db.commit()
    return APIResponse(
        message="Receivables import completed",
        data=ObligationImportResult.model_validate(result),
    )


@obligations_router.post(
    "/receivables/reset",
    response_model=APIResponse[ObligationResetResult],
)
def reset_receivables(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:payment"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
) -> APIResponse[ObligationResetResult]:
    _require_obligation_reset_admin(ctx)
    result = ObligationsImportService(db).reset_receivables(ctx, company_id=company_id)
    db.commit()
    return APIResponse(
        message="Accounts Receivable data reset",
        data=ObligationResetResult.model_validate(result),
    )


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
    from_date: date | None = None,
    to_date: date | None = None,
) -> APIResponse[ObligationSummaryResponse]:
    data = ObligationsService(db).summary(
        ctx,
        company_id,
        as_of=as_of,
        from_date=from_date,
        to_date=to_date,
    )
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
    files: Annotated[list[UploadFile], File(description="Proof of payment (one or more)")],
    amount: Annotated[Decimal | None, Form(ge=0)] = None,
    tds_amount: Annotated[Decimal | None, Form(ge=0)] = None,
    bank_code: Annotated[str | None, Form(max_length=40)] = None,
    reference: Annotated[str | None, Form(max_length=120)] = None,
    remarks: Annotated[str | None, Form(max_length=2000)] = None,
) -> APIResponse[ObligationRowResponse]:
    proofs = await _read_proofs(files)
    row = ObligationsService(db).record_settlement(
        ctx,
        "payable",
        obligation_id,
        amount=amount,
        settled_on=settled_on,
        reference=reference,
        remarks=remarks,
        proofs=proofs,
        tds_amount=tds_amount,
        bank_code=bank_code,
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
    files: Annotated[list[UploadFile], File(description="Proof of receipt (one or more)")],
    amount: Annotated[Decimal | None, Form(ge=0)] = None,
    tds_amount: Annotated[Decimal | None, Form(ge=0)] = None,
    bank_code: Annotated[str | None, Form(max_length=40)] = None,
    reference: Annotated[str | None, Form(max_length=120)] = None,
    remarks: Annotated[str | None, Form(max_length=2000)] = None,
) -> APIResponse[ObligationRowResponse]:
    proofs = await _read_proofs(files)
    row = ObligationsService(db).record_settlement(
        ctx,
        "receivable",
        obligation_id,
        amount=amount,
        settled_on=settled_on,
        reference=reference,
        remarks=remarks,
        proofs=proofs,
        tds_amount=tds_amount,
        bank_code=bank_code,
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
    as_of: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> APIResponse[list[PartySummaryResponse]]:
    rows = ObligationsService(db).list_parties(
        ctx,
        "customer",
        company_id,
        as_of=as_of,
        from_date=from_date,
        to_date=to_date,
    )
    db.commit()
    return APIResponse(message="Customers retrieved", data=rows)


@obligations_router.get("/customers/{key}", response_model=APIResponse[PartyDetailResponse])
def get_customer(
    key: str,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ar:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> APIResponse[PartyDetailResponse]:
    data = ObligationsService(db).party_detail(
        ctx,
        "customer",
        key,
        company_id,
        as_of=as_of,
        from_date=from_date,
        to_date=to_date,
    )
    return APIResponse(message="Customer retrieved", data=data)


@obligations_router.get("/vendors", response_model=APIResponse[list[PartySummaryResponse]])
def list_vendors(
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> APIResponse[list[PartySummaryResponse]]:
    rows = ObligationsService(db).list_parties(
        ctx,
        "vendor",
        company_id,
        as_of=as_of,
        from_date=from_date,
        to_date=to_date,
    )
    return APIResponse(message="Vendors retrieved", data=rows)


@obligations_router.get("/vendors/{key}", response_model=APIResponse[PartyDetailResponse])
def get_vendor(
    key: str,
    ctx: Annotated[TenantContext, Depends(require_permission("finance.ap:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    as_of: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> APIResponse[PartyDetailResponse]:
    data = ObligationsService(db).party_detail(
        ctx,
        "vendor",
        key,
        company_id,
        as_of=as_of,
        from_date=from_date,
        to_date=to_date,
    )
    return APIResponse(message="Vendor retrieved", data=data)
