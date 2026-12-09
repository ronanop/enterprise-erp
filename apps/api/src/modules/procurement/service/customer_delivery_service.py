"""Record customer deliveries so Finance can raise receivables."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.invoice_generation_task import ProcInvoiceGenerationTask
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.service.procurement_scope_validator import ProcurementScopeValidator

STATUS_DELIVERED = "delivered"
STATUS_INVOICED = "invoiced"
STATUS_REVERTED = "reverted"

# Stable challan key so invoice generation can raise AR before Delivery Status.
INVOICE_BATCH_CHALLAN_PREFIX = "invoice-batch:"


class CustomerDeliveryService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = ProcurementScopeValidator(db)

    @staticmethod
    def invoice_batch_challan_id(receipt_batch_id: UUID) -> str:
        return f"{INVOICE_BATCH_CHALLAN_PREFIX}{receipt_batch_id}"

    @staticmethod
    def is_invoice_batch_challan(challan_id: str | None) -> bool:
        return (challan_id or "").startswith(INVOICE_BATCH_CHALLAN_PREFIX)

    def upsert(
        self,
        ctx: TenantContext,
        *,
        challan_id: str,
        delivered: bool,
        order_id: UUID | None = None,
        purchase_order_number: str = "",
        grn_summary: str = "",
        customer_name: str = "",
        quantity: Decimal | float | None = None,
        invoice_number: str | None = None,
        invoice_date: date | None = None,
        billed_amount: Decimal | float | None = None,
        delivered_on: date | None = None,
        status: str | None = None,
    ) -> ProcCustomerDelivery:
        challan_key = (challan_id or "").strip()
        if not challan_key:
            raise ValidationException("challan_id is required")

        order = self._resolve_order(ctx, order_id)
        company_id = order.company_id if order is not None else ctx.company_id
        branch_id = order.branch_id if order is not None else ctx.branch_id
        if company_id is None or branch_id is None:
            raise ValidationException(
                "Delivery must be linked to a purchase order "
                "(or the user needs a company and branch)"
            )

        row = self._db.scalars(
            select(ProcCustomerDelivery).where(
                ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                ProcCustomerDelivery.challan_id == challan_key,
                ProcCustomerDelivery.is_deleted.is_(False),
            )
        ).first()
        if row is None:
            # Reuse a soft-deleted row (e.g. after Finance reset + Excel re-import)
            # instead of creating a duplicate challan_id.
            row = self._db.scalars(
                select(ProcCustomerDelivery)
                .where(
                    ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                    ProcCustomerDelivery.challan_id == challan_key,
                    ProcCustomerDelivery.is_deleted.is_(True),
                )
                .order_by(ProcCustomerDelivery.updated_at.desc())
            ).first()
            if row is not None:
                row.is_deleted = False
                row.company_id = company_id
                row.branch_id = branch_id
            else:
                row = ProcCustomerDelivery(
                    tenant_id=ctx.tenant_id,
                    company_id=company_id,
                    branch_id=branch_id,
                    challan_id=challan_key,
                    created_by=ctx.user_id,
                )
                self._db.add(row)

        row.order_header_id = order.id if order is not None else None
        row.purchase_order_number = (purchase_order_number or "").strip()[:100]
        row.grn_summary = (grn_summary or "").strip()[:255]
        row.customer_name = (customer_name or "").strip()[:255]
        row.quantity = quantity if quantity is None else Decimal(str(quantity))
        if invoice_number is not None:
            row.invoice_number = (invoice_number or "").strip()[:80] or None
        if invoice_date is not None:
            row.invoice_date = invoice_date
        if billed_amount is not None:
            row.billed_amount = Decimal(str(billed_amount))
        elif row.billed_amount is None:
            # Delivery Status sync often has invoice number but not the Accounts amount.
            resolved = self._invoice_task_amount(
                ctx,
                order_id=row.order_header_id,
                invoice_number=row.invoice_number,
                purchase_order_number=row.purchase_order_number,
            )
            if resolved is not None:
                row.billed_amount = resolved
        if status is not None:
            row.status = status
        elif delivered:
            row.status = STATUS_DELIVERED
        else:
            row.status = STATUS_REVERTED
        if delivered or status == STATUS_DELIVERED:
            # Keep the original delivered date unless the caller supplies a new one.
            row.delivered_on = delivered_on or row.delivered_on or datetime.now(UTC).date()
            # Mirror onto the Invoice Generation AR row so Finance "Delivered on" stays filled.
            self._mirror_delivered_on_to_invoice_batch(
                ctx,
                order_id=row.order_header_id,
                invoice_number=row.invoice_number,
                purchase_order_number=row.purchase_order_number,
                delivered_on=row.delivered_on,
            )
        elif status == STATUS_INVOICED and delivered_on is not None and row.delivered_on is None:
            # Invoice path may leave delivered_on empty until Delivery Status marks it.
            pass
        row.updated_by = ctx.user_id
        self._db.flush()
        return row

    def upsert_from_invoice(
        self,
        ctx: TenantContext,
        *,
        receipt_batch_id: UUID,
        order_id: UUID,
        purchase_order_number: str,
        grn_summary: str,
        customer_name: str,
        quantity: Decimal | float | None,
        invoice_number: str,
        invoice_date: date,
        billed_amount: Decimal | float | None,
    ) -> ProcCustomerDelivery:
        """Raise / refresh the AR row as soon as Accounts completes invoice generation."""
        return self.upsert(
            ctx,
            challan_id=self.invoice_batch_challan_id(receipt_batch_id),
            delivered=False,
            order_id=order_id,
            purchase_order_number=purchase_order_number,
            grn_summary=grn_summary,
            customer_name=customer_name,
            quantity=quantity,
            invoice_number=invoice_number,
            invoice_date=invoice_date,
            billed_amount=billed_amount,
            status=STATUS_INVOICED,
        )

    def ensure_from_completed_invoices(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
    ) -> int:
        """Backfill AR rows from completed Invoice Generation tasks missing invoice-batch rows."""
        stmt = select(ProcInvoiceGenerationTask).where(
            ProcInvoiceGenerationTask.tenant_id == ctx.tenant_id,
            ProcInvoiceGenerationTask.is_deleted.is_(False),
            ProcInvoiceGenerationTask.status == "completed",
            ProcInvoiceGenerationTask.invoice_number.is_not(None),
            ProcInvoiceGenerationTask.invoice_date.is_not(None),
        )
        if company_id is not None:
            stmt = stmt.where(ProcInvoiceGenerationTask.company_id == company_id)
        tasks = list(self._db.scalars(stmt).all())
        if not tasks:
            return 0

        challan_ids = [self.invoice_batch_challan_id(t.receipt_batch_id) for t in tasks]
        # Include soft-deleted rows so a Finance "Reset data" wipe is not undone on next list.
        existing_rows = list(
            self._db.scalars(
                select(ProcCustomerDelivery).where(
                    ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                    ProcCustomerDelivery.challan_id.in_(challan_ids),
                )
            ).all()
        )
        live_by_challan = {
            row.challan_id: row for row in existing_rows if not row.is_deleted
        }
        suppressed = {
            row.challan_id for row in existing_rows if row.is_deleted
        }

        created = 0
        for task in tasks:
            challan = self.invoice_batch_challan_id(task.receipt_batch_id)
            amount = Decimal(str(task.invoice_amount or 0))
            if challan in suppressed:
                continue
            if challan in live_by_challan:
                # Heal billed_amount on the existing invoice-batch row when blank.
                row = live_by_challan[challan]
                if row.billed_amount is None and amount > 0:
                    row.billed_amount = amount
                    row.updated_by = ctx.user_id
                continue
            if not task.invoice_number or task.invoice_date is None:
                continue
            self.upsert_from_invoice(
                ctx,
                receipt_batch_id=task.receipt_batch_id,
                order_id=task.order_header_id,
                purchase_order_number=task.purchase_order_number or "",
                grn_summary=task.grn_number or "",
                customer_name=task.customer_name or "",
                quantity=float(task.invoice_quantity) if task.invoice_quantity else None,
                invoice_number=task.invoice_number,
                invoice_date=task.invoice_date,
                billed_amount=float(amount) if amount > 0 else None,
            )
            created += 1
            suppressed.add(challan)  # avoid duplicate creates in the same pass
        if created:
            self._db.flush()
        return created

    def _mirror_delivered_on_to_invoice_batch(
        self,
        ctx: TenantContext,
        *,
        order_id: UUID | None,
        invoice_number: str | None,
        purchase_order_number: str | None,
        delivered_on: date,
    ) -> None:
        """Copy Delivery Status date onto matching invoice-batch AR rows."""
        stmt = select(ProcCustomerDelivery).where(
            ProcCustomerDelivery.tenant_id == ctx.tenant_id,
            ProcCustomerDelivery.is_deleted.is_(False),
            ProcCustomerDelivery.challan_id.like(f"{INVOICE_BATCH_CHALLAN_PREFIX}%"),
            ProcCustomerDelivery.delivered_on.is_(None),
        )
        if order_id is not None:
            stmt = stmt.where(ProcCustomerDelivery.order_header_id == order_id)
        elif (purchase_order_number or "").strip():
            stmt = stmt.where(
                ProcCustomerDelivery.purchase_order_number == purchase_order_number.strip()
            )
        else:
            return
        inv = (invoice_number or "").strip()
        for batch_row in self._db.scalars(stmt).all():
            if inv and (batch_row.invoice_number or "").strip().lower() not in {"", inv.lower()}:
                continue
            batch_row.delivered_on = delivered_on
            batch_row.updated_by = ctx.user_id

    def _invoice_task_amount(
        self,
        ctx: TenantContext,
        *,
        order_id: UUID | None,
        invoice_number: str | None,
        purchase_order_number: str | None = None,
    ) -> Decimal | None:
        number = (invoice_number or "").strip()
        if not number:
            return None
        stmt = select(ProcInvoiceGenerationTask).where(
            ProcInvoiceGenerationTask.tenant_id == ctx.tenant_id,
            ProcInvoiceGenerationTask.is_deleted.is_(False),
            ProcInvoiceGenerationTask.status == "completed",
            ProcInvoiceGenerationTask.invoice_number == number,
        )
        if order_id is not None:
            stmt = stmt.where(ProcInvoiceGenerationTask.order_header_id == order_id)
        elif (purchase_order_number or "").strip():
            stmt = stmt.where(
                ProcInvoiceGenerationTask.purchase_order_number == purchase_order_number.strip()
            )
        task = self._db.scalars(
            stmt.order_by(ProcInvoiceGenerationTask.completed_at.desc().nullslast())
        ).first()
        if task is None or task.invoice_amount is None:
            return None
        amount = Decimal(str(task.invoice_amount))
        return amount if amount > 0 else None

    def _resolve_order(self, ctx: TenantContext, order_id: UUID | None) -> ProcOrderHeader | None:
        if order_id is None:
            return None
        order = self._db.get(ProcOrderHeader, order_id)
        if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
            return None
        self._scope.validate_company_access(ctx, order.company_id)
        self._scope.validate_branch_access(ctx, order.branch_id)
        return order
