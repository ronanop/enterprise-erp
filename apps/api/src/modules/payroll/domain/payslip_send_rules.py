"""Pure rules for payslip email queue classification and display status."""

from __future__ import annotations


def classify_send_item(
    *,
    slip_status: str | None,
    delivery_status: str | None,
    email: str | None,
    resend: bool,
    retry_failed_only: bool = False,
) -> tuple[str, str | None]:
    status = (slip_status or "").strip().lower()
    delivery = (delivery_status or "").strip().lower()
    to = (email or "").strip()
    if status == "void":
        return "skipped", "Payslip is void"
    if retry_failed_only and delivery != "failed":
        return "skipped", "Not a failed send"
    if not to or "@" not in to:
        return "skipped", "Employee email is missing"
    if delivery == "emailed" and not resend and not retry_failed_only:
        return "skipped", "Already sent"
    return "queued", None


def display_send_status(
    *,
    delivery_status: str | None,
    item_status: str | None,
) -> str:
    item = (item_status or "").strip().lower()
    delivery = (delivery_status or "").strip().lower()
    if item in {"queued", "sending"}:
        return item
    if item == "sent" or delivery == "emailed":
        return "sent"
    if item in {"failed", "skipped"}:
        return item
    if delivery == "failed":
        return "failed"
    return "not_sent"
