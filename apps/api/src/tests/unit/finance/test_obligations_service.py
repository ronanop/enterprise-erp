from datetime import date
from decimal import Decimal
from uuid import uuid4

from modules.finance.service.obligations_service import (
    ObligationsService,
    _settlement_state,
    _Totals,
    customer_key,
)
from modules.procurement.service.finance_obligations_feed import (
    DeliveredReceivable,
    FinanceObligationsFeed,
    GrnPayable,
    parse_vendor_terms_days,
)

TODAY = date(2026, 12, 2)


def _payable(*, grn_date: date, days: int | None, amount: str = "1000") -> GrnPayable:
    return GrnPayable(
        receipt_batch_id=uuid4(),
        order_id=uuid4(),
        company_id=uuid4(),
        po_number="PO/CDT/001",
        grn_number="PO/CDT/001/001",
        grn_date=grn_date,
        vendor_id=uuid4(),
        vendor_name="Acme",
        vendor_invoice_number="INV-9",
        vendor_invoice_date=date(2026, 11, 1),
        payment_terms="Net 30" if days is not None else None,
        payment_term_days=days,
        sales_employee_name="Sales Person",
        entity_code="CDT",
        amount=Decimal(amount),
        currency_code="USD",
        exchange_rate=Decimal("2"),
    )


def _receivable(*, delivered_on: date, days: int | None, amount: str | None) -> DeliveredReceivable:
    return DeliveredReceivable(
        delivery_id=uuid4(),
        challan_id="dc-1",
        order_id=uuid4(),
        company_id=uuid4(),
        customer_po_number="CUST-PO-9",
        company_po_number="CDT PO/26-27/001",
        grn_summary="GRN-1",
        customer_name="Globex",
        sales_employee_name="OVF Owner",
        entity_code="CDT",
        invoice_number="INV-100",
        invoice_date=date(2026, 11, 15),
        reference_date=delivered_on,
        delivered_on=delivered_on,
        payment_term_days=days,
        amount=Decimal(amount) if amount is not None else None,
        currency_code="INR",
    )


def test_parse_vendor_terms_days() -> None:
    assert parse_vendor_terms_days("Net 45") == 45
    assert parse_vendor_terms_days("60 days from GRN") == 60
    assert parse_vendor_terms_days("100% Advance") == 0
    assert parse_vendor_terms_days("As agreed") is None
    assert parse_vendor_terms_days("") is None
    assert parse_vendor_terms_days(None) is None
    assert parse_vendor_terms_days("Net 9999") is None


def test_payable_due_date_is_grn_date_plus_terms() -> None:
    row = ObligationsService._payable_row(_payable(grn_date=date(2026, 11, 20), days=30), TODAY)
    assert row.due_date == date(2026, 12, 20)
    assert row.days_to_due == 18
    # 20 Dec is still within the current month → upcoming.
    assert row.status == "upcoming"
    assert row.amount == 1000.0
    assert row.amount_base == 2000.0
    assert row.sales_employee_name == "Sales Person"
    assert row.invoice_date == date(2026, 11, 1)
    assert row.entity_code == "CDT"
    assert row.company_entity == "Cache DigiTech Pvt. Ltd."


def test_payable_status_boundaries() -> None:
    overdue = ObligationsService._payable_row(_payable(grn_date=date(2026, 10, 1), days=30), TODAY)
    assert overdue.status == "overdue"
    assert overdue.days_to_due < 0

    # Due 2 Dec 2026 — same calendar month as TODAY → upcoming.
    due_this_month = ObligationsService._payable_row(
        _payable(grn_date=date(2026, 11, 2), days=30), TODAY
    )
    assert due_this_month.days_to_due == 0
    assert due_this_month.status == "upcoming"

    # Due 10 Dec 2026 — still this month → upcoming.
    due_in_8 = ObligationsService._payable_row(
        _payable(grn_date=date(2026, 11, 10), days=30), TODAY
    )
    assert due_in_8.days_to_due == 8
    assert due_in_8.status == "upcoming"

    # Due next month → due soon.
    due_next_month = ObligationsService._payable_row(
        _payable(grn_date=date(2026, 12, 15), days=30), TODAY
    )
    assert due_next_month.status == "due_soon"


def test_payable_without_terms_defaults_to_upcoming() -> None:
    row = ObligationsService._payable_row(_payable(grn_date=date(2026, 11, 20), days=None), TODAY)
    assert row.due_date is None
    assert row.days_to_due is None
    assert row.status == "upcoming"


def test_receivable_due_date_is_reference_date_plus_customer_terms() -> None:
    row = ObligationsService._receivable_row(
        _receivable(delivered_on=date(2026, 11, 25), days=45, amount="5000"), TODAY
    )
    assert row.due_date == date(2027, 1, 9)
    assert row.status == "due_soon"
    assert row.amount == 5000.0
    assert row.po_number == "CUST-PO-9"
    assert row.document_number == "INV-100"
    assert row.company_po_number == "CDT PO/26-27/001"
    assert row.invoice_date == date(2026, 11, 15)
    assert row.sales_employee_name == "OVF Owner"
    assert row.entity_code == "CDT"
    assert row.company_entity == "Cache DigiTech Pvt. Ltd."


def test_summary_counts_unvalued_rows_without_adding_amounts() -> None:
    rows = [
        ObligationsService._receivable_row(
            _receivable(delivered_on=date(2026, 10, 1), days=30, amount="100"), TODAY
        ),
        ObligationsService._receivable_row(
            _receivable(delivered_on=date(2026, 10, 1), days=30, amount=None), TODAY
        ),
        ObligationsService._receivable_row(
            _receivable(delivered_on=date(2026, 10, 1), days=None, amount="50"), TODAY
        ),
    ]
    side = ObligationsService._summarize(rows)
    assert side.count == 3
    assert side.overdue_count == 2
    assert side.overdue_amount == 100.0
    assert side.unvalued_count == 1
    assert side.total_amount == 150.0


def test_sorting_puts_most_urgent_first() -> None:
    rows = [
        ObligationsService._payable_row(_payable(grn_date=date(2026, 11, 20), days=None), TODAY),
        ObligationsService._payable_row(_payable(grn_date=date(2026, 11, 20), days=60), TODAY),
        ObligationsService._payable_row(_payable(grn_date=date(2026, 10, 1), days=30), TODAY),
    ]
    ordered = ObligationsService._sorted(rows)
    assert ordered[0].status == "overdue"


def test_allocate_shares_customer_total_by_quantity() -> None:
    total = Decimal("1000")
    allocate = FinanceObligationsFeed._allocate
    assert allocate(
        total, delivered_qty=Decimal("2"), po_total_qty=Decimal("10"), sole_delivery=False
    ) == Decimal("200.00")
    assert allocate(
        total, delivered_qty=Decimal("20"), po_total_qty=Decimal("10"), sole_delivery=False
    ) == Decimal("1000.00")
    assert allocate(total, delivered_qty=None, po_total_qty=None, sole_delivery=True) == Decimal(
        "1000.00"
    )
    assert allocate(total, delivered_qty=None, po_total_qty=None, sole_delivery=False) is None


def test_settlement_state_pending_partial_settled() -> None:
    assert _settlement_state(Decimal("100"), _Totals()) == ("pending", Decimal("100"))
    assert _settlement_state(Decimal("100"), _Totals(amount=Decimal("40"), count=1)) == (
        "partial",
        Decimal("60"),
    )
    assert _settlement_state(Decimal("100"), _Totals(amount=Decimal("100"), count=2)) == (
        "settled",
        Decimal("0"),
    )
    # Cash + TDS together close the document.
    assert _settlement_state(
        Decimal("200000"),
        _Totals(amount=Decimal("180000"), tds_amount=Decimal("20000"), count=1),
    ) == ("settled", Decimal("0"))
    assert _settlement_state(
        Decimal("200000"),
        _Totals(amount=Decimal("180000"), tds_amount=Decimal("10000"), count=1),
    ) == ("partial", Decimal("10000"))
    assert _settlement_state(Decimal("100"), _Totals(amount=Decimal("120"), count=1))[1] == 0
    assert _settlement_state(None, _Totals(amount=Decimal("5"), count=1)) == ("settled", None)
    assert _settlement_state(None, _Totals()) == ("pending", None)


def test_settled_payable_is_paid_and_sorts_last() -> None:
    overdue_item = _payable(grn_date=date(2026, 10, 1), days=30)
    settled = ObligationsService._payable_row(
        overdue_item, TODAY, _Totals(amount=Decimal("1000"), count=1, last_settled_on=TODAY)
    )
    assert settled.status == "paid"
    assert settled.settlement_status == "settled"
    assert settled.outstanding_amount == 0.0
    assert settled.settled_amount_base == 2000.0

    open_row = ObligationsService._payable_row(
        _payable(grn_date=date(2026, 11, 20), days=60), TODAY
    )
    ordered = ObligationsService._sorted([settled, open_row])
    assert ordered[-1].id == settled.id

    side = ObligationsService._summarize([settled, open_row])
    assert side.count == 2
    assert side.settled_count == 1
    assert side.overdue_count == 0
    assert side.total_amount == 4000.0
    assert side.settled_amount == 2000.0
    assert side.outstanding_amount == 2000.0


def test_partial_receipt_reduces_outstanding_and_buckets_by_lateness() -> None:
    row = ObligationsService._receivable_row(
        _receivable(delivered_on=date(2026, 9, 1), days=30, amount="1000"),
        TODAY,
        _Totals(amount=Decimal("400"), count=1),
    )
    assert row.settlement_status == "partial"
    assert row.outstanding_amount == 600.0
    assert row.status == "overdue"
    side = ObligationsService._summarize([row])
    assert side.overdue_amount == 600.0
    assert side.overdue_60_plus_amount == 600.0
    assert side.overdue_0_30_amount == 0.0
    assert side.settled_amount == 400.0


def test_parties_group_by_key_and_total_what_was_paid() -> None:
    vendor_id = uuid4()
    a = _payable(grn_date=date(2026, 11, 20), days=30)
    b = _payable(grn_date=date(2026, 10, 1), days=30)
    rows = [
        ObligationsService._payable_row(
            GrnPayable(**{**a.__dict__, "vendor_id": vendor_id}), TODAY
        ),
        ObligationsService._payable_row(
            GrnPayable(**{**b.__dict__, "vendor_id": vendor_id}),
            TODAY,
            _Totals(amount=Decimal("500"), count=1, last_settled_on=date(2026, 11, 1)),
        ),
    ]
    parties = ObligationsService._parties("vendor", rows)
    assert len(parties) == 1
    party = parties[0]
    assert party.key == str(vendor_id)
    assert party.document_count == 2
    assert party.open_count == 2
    assert party.settled_amount == 1000.0
    assert party.outstanding_amount == 3000.0
    assert party.last_settled_on == date(2026, 11, 1)


def test_customer_key_is_url_safe_and_stable() -> None:
    assert customer_key("  Globex  Corp. (India) ") == "globex-corp-india"
    assert customer_key(customer_key("Globex Corp")) == "globex-corp"
    assert customer_key("") == "unknown-customer"
    assert customer_key(None) == "unknown-customer"
