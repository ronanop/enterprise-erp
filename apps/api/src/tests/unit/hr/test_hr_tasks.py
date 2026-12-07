"""Unit tests for HR Celery task registration."""

from modules.hr import tasks
from workers.celery_app import celery_app


def test_hr_tasks_registered():
    assert callable(tasks.attendance_auto_lock)
    assert callable(tasks.leave_balance_accrual)
    assert callable(tasks.leave_balance_monthly_credit)
    assert callable(tasks.leave_carry_forward_year_end)
    assert callable(tasks.leave_reminders)
    assert callable(tasks.performance_review_due)
    assert callable(tasks.training_due_alerts)
    assert callable(tasks.separation_followups)


def test_leave_auto_credit_in_beat_schedule():
    beat = celery_app.conf.beat_schedule or {}
    monthly = beat.get("hr-leave-balance-monthly-credit")
    assert monthly is not None
    assert monthly["task"] == "hr.leave_balance_monthly_credit"
    cf = beat.get("hr-leave-carry-forward-year-end")
    assert cf is not None
    assert cf["task"] == "hr.leave_carry_forward_year_end"
