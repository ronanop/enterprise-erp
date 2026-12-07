"""Inventory aging buckets and the invoice-date / payment-terms aging rule."""

from datetime import date, datetime, timedelta, timezone

import pytest

from modules.procurement.service.inventory_ownership_service import aging_bucket
from modules.procurement.service.scm_handoff_service import ScmHandoffService


@pytest.mark.parametrize(
    ("age", "bucket"),
    [(0, "0-30"), (30, "0-30"), (31, "31-90"), (180, "91-180"), (365, "181-365"), (507, "365+")],
)
def test_aging_bucket(age, bucket):
    assert aging_bucket(age) == bucket


def _days_ago(days: int) -> date:
    return date.today() - timedelta(days=days)


def test_ageing_is_days_since_invoice_minus_payment_terms():
    # 100 days since invoice, 30-day terms -> 70 days of aging.
    aging = ScmHandoffService._inventory_ageing_days(
        invoice_date=_days_ago(100), receipt_at=None, payment_terms_days=30
    )
    assert aging == 70


def test_ageing_never_negative_while_within_credit_period():
    # Invoice 10 days ago with 45-day terms: still inside the credit period.
    aging = ScmHandoffService._inventory_ageing_days(
        invoice_date=_days_ago(10), receipt_at=None, payment_terms_days=45
    )
    assert aging == 0


def test_ageing_without_terms_is_plain_days_since_invoice():
    assert (
        ScmHandoffService._inventory_ageing_days(invoice_date=_days_ago(25), receipt_at=None)
        == 25
    )


def test_ageing_falls_back_to_receipt_date_when_invoice_date_missing():
    receipt_at = datetime.now(timezone.utc) - timedelta(days=60)
    assert (
        ScmHandoffService._inventory_ageing_days(
            invoice_date=None, receipt_at=receipt_at, payment_terms_days=15
        )
        == 45
    )


def test_ageing_unknown_when_no_dates():
    assert ScmHandoffService._inventory_ageing_days(invoice_date=None, receipt_at=None) is None
