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

SETTLEMENT_BANK_OPTIONS = ("ICICI-428", "ICICI-427", "BOB-006")

_BANK_ALIASES = {
    "ICICI428": "ICICI-428",
    "ICICI427": "ICICI-427",
    "BOB006": "BOB-006",
}


def _normalize_bank_code(bank_code: str | None) -> str:
    """Accept ``ICICI-428`` or legacy ``ICICI428`` / ``icici 427`` forms."""
    raw = (bank_code or "").strip().upper().replace(" ", "")
    if not raw:
        return ""
    if raw in SETTLEMENT_BANK_OPTIONS:
        return raw
    return _BANK_ALIASES.get(raw, raw)


@dataclass(frozen=True, kw_only=True)
class SettlementProof:
    file_name: str
    content: bytes
    content_type: str | None = None


@dataclass(frozen=True, kw_only=True)
class SettlementRecord:
    id: UUID
    kind: str
    obligation_id: UUID
    order_id: UUID | None
    challan_id: str | None
    company_id: UUID
    # Cash paid / received, in the obligation's own currency.
    amount: Decimal
    tds_amount: Decimal
    bank_code: str | None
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
        tds_amount=Decimal(str(getattr(row, "tds_amount", 0) or 0)),
        bank_code=(getattr(row, "bank_code", None) or None),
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
        attachments = AttachmentService(self._db)
        row = attachments.get(ctx, record.document_attachment_id)
        stored = (row.file_path or "").strip()
        if stored.startswith("import://"):
            note = (record.remarks or "Excel import opening settlement").encode("utf-8")
            return None, row.file_name, row.content_type or "text/plain", note
        download = attachments.resolve_download(ctx, record.document_attachment_id)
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
        file_name: str | None = None,
        content: bytes | None = None,
        content_type: str | None = None,
        proofs: list[SettlementProof] | None = None,
        tds_amount: Decimal | None = None,
        bank_code: str | None = None,
        skip_antivirus: bool = False,
    ) -> SettlementRecord:
        if kind not in (KIND_PAYABLE, KIND_RECEIVABLE):
            raise ValidationException("Unknown settlement kind")
        if amount is None or amount < 0:
            raise ValidationException("Amount cannot be negative")
        tds = Decimal(str(tds_amount or 0))
        if tds < 0:
            raise ValidationException("TDS cannot be negative")
        if amount <= 0 and tds <= 0:
            raise ValidationException("Enter a payment amount and/or TDS greater than zero")

        bank = _normalize_bank_code(bank_code)
        if bank and bank not in SETTLEMENT_BANK_OPTIONS:
            raise ValidationException("Choose one of the listed banks")

        files: list[SettlementProof] = list(proofs or [])
        if not files and file_name and content:
            files = [
                SettlementProof(file_name=file_name, content=content, content_type=content_type)
            ]
        if not files:
            raise ValidationException("A supporting document is required")
        for proof in files:
            if not (proof.file_name or "").strip() or not proof.content:
                raise ValidationException("A supporting document is required")

        target = (
            self._payable_target(ctx, obligation_id)
            if kind == KIND_PAYABLE
            else self._receivable_target(ctx, obligation_id)
        )

        settlement_id = uuid4()
        # Store documents first: validation of type / size leaves no settlement row on failure.
        from modules.crm.service.attachment_service import AttachmentService

        attachments = AttachmentService(self._db)
        primary = None
        for proof in files:
            # Excel-import stubs: metadata-only path (no MinIO/disk/ClamAV). Real uploads
            # still go through content_base64 + scan. Bulk import was ~50s+ and the Next
            # rewrite proxy resets around 30s ("could not reach the API").
            if skip_antivirus:
                safe = (proof.file_name or "import-opening.txt").strip() or "import-opening.txt"
                attachment = attachments.create(
                    ctx,
                    entity_type=SETTLEMENT_ATTACHMENT_ENTITY,
                    entity_id=settlement_id,
                    file_name=safe,
                    category=_PROOF_CATEGORY,
                    branch_id=target["branch_id"],
                    company_id=target["company_id"],
                    file_path=f"import://{safe}",
                    content_type=proof.content_type or "text/plain",
                    # ck_crm_attachment_source allows upload|link|cloud only — not "system".
                    source="link",
                )
            else:
                attachment = attachments.create(
                    ctx,
                    entity_type=SETTLEMENT_ATTACHMENT_ENTITY,
                    entity_id=settlement_id,
                    file_name=proof.file_name,
                    category=_PROOF_CATEGORY,
                    branch_id=target["branch_id"],
                    company_id=target["company_id"],
                    content_base64=base64.b64encode(proof.content).decode("ascii"),
                    content_type=proof.content_type,
                )
            if primary is None:
                primary = attachment
        assert primary is not None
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
            tds_amount=tds.quantize(Decimal("0.0001")),
            bank_code=bank or None,
            currency_code=target["currency_code"],
            exchange_rate=target["exchange_rate"],
            settled_on=settled_on,
            reference=(reference or "").strip()[:120] or None,
            remarks=(remarks or "").strip() or None,
            document_attachment_id=primary.id,
            document_file_name=primary.file_name,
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
        if delivery is None or delivery.tenant_id != ctx.tenant_id:
            raise NotFoundException(
                "Receivable not found. Refresh the page — it may have been cleared by Reset data."
            )
        if delivery.is_deleted:
            raise NotFoundException(
                "This receivable was cleared by Reset data. Refresh the page, then import again."
            )
        if delivery.status not in ("delivered", "invoiced"):
            raise NotFoundException("Receivable not found. Refresh the page and try again.")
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
