from modules.payroll.domain.payslip_send_rules import classify_send_item, display_send_status


def test_skip_missing_email_and_already_sent():
    assert classify_send_item(
        slip_status="issued",
        delivery_status="pending",
        email="",
        resend=False,
    ) == ("skipped", "Employee email is missing")
    assert classify_send_item(
        slip_status="issued",
        delivery_status="emailed",
        email="ada@example.com",
        resend=False,
    ) == ("skipped", "Already sent")
    assert classify_send_item(
        slip_status="issued",
        delivery_status="emailed",
        email="ada@example.com",
        resend=True,
    ) == ("queued", None)


def test_retry_failed_only():
    assert classify_send_item(
        slip_status="issued",
        delivery_status="failed",
        email="ada@example.com",
        resend=False,
        retry_failed_only=True,
    ) == ("queued", None)
    assert classify_send_item(
        slip_status="issued",
        delivery_status="pending",
        email="ada@example.com",
        resend=False,
        retry_failed_only=True,
    ) == ("skipped", "Not a failed send")


def test_display_status_prefers_in_flight_item():
    assert display_send_status(delivery_status="emailed", item_status="queued") == "queued"
    assert display_send_status(delivery_status="pending", item_status=None) == "not_sent"
    assert display_send_status(delivery_status="emailed", item_status="skipped") == "sent"
    assert display_send_status(delivery_status="failed", item_status=None) == "failed"
