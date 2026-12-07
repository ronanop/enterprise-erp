"""Payments to vendors / receipts from customers, recorded by Finance.

Finance owns the decision (who may pay or receive, and how much is outstanding); this
service stores the settlement and its proof-of-payment document, and publishes the totals
so the Procurement Delivery Status screen can show Paid / Received without reading
Finance data.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import NotFoundException, ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.obligation_settlement import (
    KIND_PAYABLE,
    KIND_RECEIVABLE,
    ProcObligationSettlement,
)
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.models.receipt_batch import ProcOrderReceiptBatch
from modules.procurement.service.procurement_scope_validator import ProcurementScopeValidator

SETTLEMENT_ATTACHMENT_ENTITY = "proc_obligation_settlement"
# crm_attachment.category is a closed CHECK list; proofs are told apart by their entity type.
_PROOF_CATEGORY = "other"


@dataclass(frozen=True, kw_only=True)
class SettlementRecord:
    id: UUID
    kind: str
    obligation_id: UUID
    order_id: UUID | None
    challan_id: str | None
    company_id: UUID
    # In the obligation's own currency.
    amount: Decimal
    currency_code: str
    exchange_rate: Decimal
    settled_on: date
    reference: str | None
    remarks: str | None
    document_attachment_id: UUID
    document_file_name: str
    created_at: datetime | None


def _record(row: ProcObligationSettlement) -> SettlementRecord:
    return SettlementRecord(
        id=row.id,
        kind=row.kind,
        obligation_id=row.obligation_id,
        order_id=row.order_header_id,
        challan_id=row.challan_id,
        company_id=row.company_id,
        amount=Decimal(str(row.amount)),
        currency_code=row.currency_code,
        exchange_rate=Decimal(str(row.exchange_rate)) or Decimal("1"),
        settled_on=row.settled_on,
        reference=row.reference,
        remarks=row.remarks,
        document_attachment_id=row.document_attachment_id,
        document_file_name=row.document_file_name,
        created_at=row.created_at,
    )


class ObligationSettlementService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = ProcurementScopeValidator(db)

    # -- reads --------------------------------------------------------------
    def list_records(
        self,
        ctx: TenantContext,
        kind: str | None = None,
        *,
        company_id: UUID | None = None,
        obligation_ids: list[UUID] | None = None,
    ) -> list[SettlementRecord]:
        stmt = (
            select(ProcObligationSettlement)
            .where(
                ProcObligationSettlement.tenant_id == ctx.tenant_id,
                ProcObligationSettlement.is_deleted.is_(False),
            )
            .order_by(
                ProcObligationSettlement.settled_on.desc(),
                ProcObligationSettlement.created_at.desc(),
            )
        )
        if kind is not None:
            stmt = stmt.where(ProcObligationSettlement.kind == kind)
        if company_id is not None:
            stmt = stmt.where(ProcObligationSettlement.company_id == company_id)
        if obligation_ids is not None:
            if not obligation_ids:
                return []
            stmt = stmt.where(ProcObligationSettlement.obligation_id.in_(obligation_ids))
        return [_record(row) for row in self._db.scalars(stmt).all()]

    def get_record(self, ctx: TenantContext, settlement_id: UUID, kind: str) -> SettlementRecord:
        row = self._db.get(ProcObligationSettlement, settlement_id)
        if row is None or row.is_deleted or row.tenant_id != ctx.tenant_id or row.kind != kind:
            raise NotFoundException("Settlement not found")
        self._scope.validate_company_access(ctx, row.company_id)
        return _record(row)

    def resolve_document(self, ctx: TenantContext, settlement_id: UUID, kind: str) -> tuple:
        """Return (path|None, file_name, content_type, content|None) for the proof document."""
        from modules.crm.service.attachment_service import AttachmentService

        record = self.get_record(ctx, settlement_id, kind)
        download = AttachmentService(self._db).resolve_download(ctx, record.document_attachment_id)
        return download.path, download.file_name, download.content_type, download.content

    # -- writes -------------------------------------------------------------
    def record(
        self,
        ctx: TenantContext,
        *,
        kind: str,
        obligation_id: UUID,
        amount: Decimal,
        settled_on: date,
        reference: str | None,
        remarks: str | None,
        file_name: str,
        content: bytes,
        content_type: str | None,
    ) -> SettlementRecord:
        if kind not in (KIND_PAYABLE, KIND_RECEIVABLE):
            raise ValidationException("Unknown settlement kind")
        if amount is None or amount <= 0:
            raise ValidationException("Amount must be greater than zero")
        if not (file_name or "").strip() or not content:
            raise ValidationException("A supporting document is required")

        target = (
            self._payable_target(ctx, obligation_id)
            if kind == KIND_PAYABLE
            else self._receivable_target(ctx, obligation_id)
        )

        settlement_id = uuid4()
        # Store the document first: it validates type / size, so a bad file leaves no row.
        from modules.crm.service.attachment_service import AttachmentService

        attachment = AttachmentService(self._db).create(
            ctx,
            entity_type=SETTLEMENT_ATTACHMENT_ENTITY,
            entity_id=settlement_id,
            file_name=file_name,
            category=_PROOF_CATEGORY,
            branch_id=target["branch_id"],
            company_id=target["company_id"],
            content_base64=base64.b64encode(content).decode("ascii"),
            content_type=content_type,
        )
        row = ProcObligationSettlement(
            id=settlement_id,
            tenant_id=ctx.tenant_id,
            company_id=target["company_id"],
            branch_id=target["branch_id"],
            kind=kind,
            obligation_id=obligation_id,
            order_header_id=target["order_id"],
            challan_id=target["challan_id"],
            amount=amount.quantize(Decimal("0.0001")),
            currency_code=target["currency_code"],
            exchange_rate=target["exchange_rate"],
            settled_on=settled_on,
            reference=(reference or "").strip()[:120] or None,
            remarks=(remarks or "").strip() or None,
            document_attachment_id=attachment.id,
            document_file_name=attachment.file_name,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._db.add(row)
        self._db.flush()
        return _record(row)

    # -- targets ------------------------------------------------------------
    def _payable_target(self, ctx: TenantContext, receipt_batch_id: UUID) -> dict:
        batch = self._db.get(ProcOrderReceiptBatch, receipt_batch_id)
        if batch is None or batch.is_deleted or batch.tenant_id != ctx.tenant_id:
            raise NotFoundException("Payable not found")
        order = self._db.get(ProcOrderHeader, batch.order_header_id)
        if order is None or order.is_deleted:
            raise NotFoundException("Payable not found")
        self._scope.validate_company_access(ctx, order.company_id)
        self._scope.validate_branch_access(ctx, order.branch_id)
        return {
            "company_id": order.company_id,
            "branch_id": order.branch_id,
            "order_id": order.id,
            "challan_id": None,
            "currency_code": order.currency_code or "INR",
            "exchange_rate": Decimal(str(order.exchange_rate or 1)) or Decimal("1"),
        }

    def _receivable_target(self, ctx: TenantContext, delivery_id: UUID) -> dict:
        delivery = self._db.get(ProcCustomerDelivery, delivery_id)
        if (
            delivery is None
            or delivery.is_deleted
            or delivery.tenant_id != ctx.tenant_id
            or delivery.status != "delivered"
        ):
            raise NotFoundException("Receivable not found")
        self._scope.validate_company_access(ctx, delivery.company_id)
        self._scope.validate_branch_access(ctx, delivery.branch_id)
        return {
            "company_id": delivery.company_id,
            "branch_id": delivery.branch_id,
            "order_id": delivery.order_header_id,
            "challan_id": delivery.challan_id,
            "currency_code": "INR",
            "exchange_rate": Decimal("1"),
        }
