"""Read-only paid / received status for the Procurement Delivery Status screen.

Finance records the payments and receipts; Procurement only needs to see whether the vendor
has been paid (per PO) and whether the customer has paid (per delivery challan).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.obligation_settlement import KIND_PAYABLE, KIND_RECEIVABLE
from modules.procurement.service.finance_obligations_feed import FinanceObligationsFeed
from modules.procurement.service.obligation_settlement_service import (
    ObligationSettlementService,
)
from modules.procurement.service.procurement_scope_validator import ProcurementScopeValidator

_EPSILON = Decimal("0.01")


@dataclass(frozen=True, kw_only=True)
class PayableStatus:
    order_id: UUID
    po_number: str
    total_amount: Decimal
    paid_amount: Decimal
    # 'pending' | 'partial' | 'paid'
    status: str
    last_paid_on: date | None


@dataclass(frozen=True, kw_only=True)
class ReceivableStatus:
    challan_id: str
    order_id: UUID | None
    total_amount: Decimal | None
    received_amount: Decimal
    # 'pending' | 'partial' | 'received'
    status: str
    last_received_on: date | None


def _paid_in_full(amount: Decimal | None, settled: Decimal, count: int) -> bool:
    if count == 0:
        return False
    if amount is None:
        return True
    return amount - settled <= _EPSILON


class SettlementStatusService:
    def __init__(self, db: Session) -> None:
        self._feed = FinanceObligationsFeed(db)
        self._settlements = ObligationSettlementService(db)
        self._scope = ProcurementScopeValidator(db)

    def payables_by_order(self, ctx: TenantContext) -> list[PayableStatus]:
        company_id = self._scope.resolve_list_company_id(ctx, None)
        batches = self._feed.list_grn_payables(ctx, company_id)
        records = self._settlements.list_records(ctx, KIND_PAYABLE, company_id=company_id)
        paid: dict[UUID, Decimal] = {}
        counts: dict[UUID, int] = {}
        last: dict[UUID, date] = {}
        for record in records:
            paid[record.obligation_id] = (
                paid.get(record.obligation_id, Decimal("0")) + record.amount
            )
            counts[record.obligation_id] = counts.get(record.obligation_id, 0) + 1
            last[record.obligation_id] = max(
                last.get(record.obligation_id, record.settled_on), record.settled_on
            )

        by_order: dict[UUID, list] = {}
        for batch in batches:
            by_order.setdefault(batch.order_id, []).append(batch)

        out: list[PayableStatus] = []
        for order_id, items in by_order.items():
            total = Decimal("0")
            settled = Decimal("0")
            full = 0
            any_paid = False
            last_paid: date | None = None
            for item in items:
                batch_paid = paid.get(item.receipt_batch_id, Decimal("0"))
                count = counts.get(item.receipt_batch_id, 0)
                total += item.amount * item.exchange_rate
                # A batch can never count for more than its own value.
                settled += min(batch_paid, item.amount) * item.exchange_rate
                if count:
                    any_paid = True
                    day = last[item.receipt_batch_id]
                    last_paid = day if last_paid is None else max(last_paid, day)
                if _paid_in_full(item.amount, batch_paid, count):
                    full += 1
            if full == len(items):
                status = "paid"
            elif any_paid:
                status = "partial"
            else:
                status = "pending"
            out.append(
                PayableStatus(
                    order_id=order_id,
                    po_number=items[0].po_number,
                    total_amount=total.quantize(Decimal("0.01")),
                    paid_amount=settled.quantize(Decimal("0.01")),
                    status=status,
                    last_paid_on=last_paid,
                )
            )
        return out

    def receivables_by_challan(self, ctx: TenantContext) -> list[ReceivableStatus]:
        company_id = self._scope.resolve_list_company_id(ctx, None)
        deliveries = self._feed.list_delivered_receivables(ctx, company_id)
        records = self._settlements.list_records(ctx, KIND_RECEIVABLE, company_id=company_id)
        paid: dict[UUID, Decimal] = {}
        counts: dict[UUID, int] = {}
        last: dict[UUID, date] = {}
        for record in records:
            paid[record.obligation_id] = (
                paid.get(record.obligation_id, Decimal("0")) + record.amount
            )
            counts[record.obligation_id] = counts.get(record.obligation_id, 0) + 1
            last[record.obligation_id] = max(
                last.get(record.obligation_id, record.settled_on), record.settled_on
            )

        out: list[ReceivableStatus] = []
        for item in deliveries:
            received = paid.get(item.delivery_id, Decimal("0"))
            count = counts.get(item.delivery_id, 0)
            if _paid_in_full(item.amount, received, count):
                status = "received"
            elif count:
                status = "partial"
            else:
                status = "pending"
            out.append(
                ReceivableStatus(
                    challan_id=item.challan_id,
                    order_id=item.order_id,
                    total_amount=item.amount,
                    received_amount=(
                        min(received, item.amount) if item.amount is not None else received
                    ).quantize(Decimal("0.01")),
                    status=status,
                    last_received_on=last.get(item.delivery_id),
                )
            )
        return out
