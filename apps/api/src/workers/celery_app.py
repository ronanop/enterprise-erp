"""Celery application configuration — standalone HRMS."""

from celery import Celery
from celery.schedules import crontab

from core.config import settings
from modules.platform.celery_signals import install_celery_correlation

celery_app = Celery(
    "hrms_workers",
    broker=settings.celery_broker_url,
    backend=settings.celery_result_backend,
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_track_started=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    beat_schedule={
        "hr-biometric-fetch-punches": {
            # Pull/ADMS-LAN devices: today's punches every 5s for live attendance + payroll.
            # Beat schedules the next run after the previous task finishes (no pile-up).
            "task": "hr.biometric_fetch_punches",
            "schedule": 5.0,
        },
        "hr-attendance-auto-absent": {
            "task": "hr.attendance_auto_absent",
            "schedule": 3600.0,
        },
        "hr-attendance-auto-lock": {
            "task": "hr.attendance_auto_lock",
            "schedule": 3600.0,
        },
        # Leave monthly credit: last completed calendar month (idempotent via last_accrual_yyyymm).
        # Daily so a missed 1st-of-month still catches up; already-credited periods no-op.
        "hr-leave-balance-monthly-credit": {
            "task": "hr.leave_balance_monthly_credit",
            "schedule": crontab(hour=1, minute=30),
        },
        # FY carry-forward (Mar–Feb): run on 1 March UTC after prior FY closes.
        "hr-leave-carry-forward-year-end": {
            "task": "hr.leave_carry_forward_year_end",
            "schedule": crontab(month_of_year=3, day_of_month=1, hour=2, minute=0),
        },
        "ess-integration-pull": {
            "task": "ess.integration_pull",
            "schedule": float(settings.ess_integration_interval_seconds or 5),
        },
        "hr-biometric-bridge-pull": {
            "task": "hr.biometric_bridge_pull",
            "schedule": float(settings.biometric_bridge_interval_seconds or 5),
        },
        "platform.outbox_drain": {
            "task": "platform.outbox_drain",
            "schedule": 15.0,
        },
        "payroll.payslip_send_drain": {
            "task": "payroll.payslip_send_drain",
            "schedule": 15.0,
        },
        "platform.outbox_purge": {
            "task": "platform.outbox_purge",
            "schedule": 3600.0,
        },
        "platform.retention_purge": {
            "task": "platform.retention_purge",
            "schedule": 3600.0,
        },
    },
)

install_celery_correlation()

celery_app.autodiscover_tasks(
    [
        "workers",
        "modules.foundation",
        "modules.platform",
        "modules.hr",
        "modules.ess",
        "modules.payroll",
        "modules.recruitment",
    ],
    related_name="tasks",
    force=True,
)
