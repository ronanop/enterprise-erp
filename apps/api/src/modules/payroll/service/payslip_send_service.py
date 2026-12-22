"""Queue and deliver monthly payslip emails."""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException, NotFoundException, ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.notification import NtfDelivery, NtfEvent
from modules.foundation.service.notification_service import NotificationService
from modules.hr.models.employee_profile import HrEmployeeProfile
from modules.hr.models.employment import HrEmployment
from modules.master_data.published import EmployeeRead
from modules.organization.models.branch import OrgBranch
from modules.organization.models.hierarchy import OrgDepartment
from modules.payroll.adapters.hr_port import PayrollHrAdapter
from modules.payroll.adapters.org_port import PayrollOrgAdapter
from modules.payroll.domain.payslip_month import month_key_for_payslip
from modules.payroll.domain.payslip_pdf import build_payslip_pdf_bytes
from modules.payroll.domain.payslip_send_rules import classify_send_item, display_send_status
from modules.payroll.models import PayPayrollPeriod, PayPayslip, PayPayslipSendBatch, PayPayslipSendItem
from modules.payroll.repository.payslip_repository import PayslipRepository
from modules.payroll.repository.payslip_send_repository import PayslipSendRepository
from modules.payroll.service.payslip_service import PayslipService
from modules.platform.compat.audit_facade import PlatformAuditFacade

_MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)
_STALE_SENDING = timedelta(minutes=15)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _month_label(month_key: str) -> str:
    try:
        year, month = month_key.split("-")
        return f"{_MONTHS[int(month) - 1]} {year}"
    except Exception:
        return month_key


def _mask_account(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if len(raw) <= 4:
        return raw
    return f"{'*' * (len(raw) - 4)}{raw[-4:]}"


def _worker_ctx(batch: PayPayslipSendBatch) -> TenantContext:
    return TenantContext(
        tenant_id=batch.tenant_id,
        user_id=batch.created_by or batch.updated_by or batch.tenant_id,
        user_type="tenant_admin",
        company_id=batch.company_id,
        branch_id=batch.branch_id,
        tenant_wide=True,
        all_companies=True,
    )


class PayslipSendService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = PayslipSendRepository(db)
        self._slips = PayslipRepository(db)
        self._payslips = PayslipService(db)
        self._org = PayrollOrgAdapter(db)
        self._hr = PayrollHrAdapter(db)
        self._audit = PlatformAuditFacade(db)
        self._notify = NotificationService(db)

    def _normalize_month(self, month: str) -> str:
        key = (month or "").strip()[:7]
        if len(key) != 7 or key[4] != "-":
            raise ValidationException("Month must be YYYY-MM")
        return key

    def _period_for(self, slip: PayPayslip) -> PayPayrollPeriod | None:
        return self._db.scalar(
            select(PayPayrollPeriod).where(
                PayPayrollPeriod.id == slip.payroll_period_id,
                PayPayrollPeriod.is_deleted.is_(False),
            )
        )

    def _month_key(self, slip: PayPayslip) -> str:
        return month_key_for_payslip(slip, self._period_for(slip))

    def _employee(self, employee_id: UUID) -> EmployeeRead | None:
        return self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == employee_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )

    def _slips_for_month(
        self,
        ctx: TenantContext,
        month_key: str,
        company_id: UUID | None,
    ) -> list[PayPayslip]:
        rows = self._slips.list_rows(ctx, company_id)
        return [row for row in rows if self._month_key(row) == month_key]

    def _overlaps(self, batch: PayPayslipSendBatch, company_id: UUID | None) -> bool:
        if batch.entity_scope == "all" or company_id is None:
            return True
        return batch.entity_scope == "one" and batch.target_company_id == company_id

    def _refresh_counts(self, batch: PayPayslipSendBatch) -> None:
        items = self._repo.items_for_batch(batch.id)
        batch.total_count = len(items)
        batch.queued_count = sum(1 for row in items if row.status in {"queued", "sending"})
        batch.sent_count = sum(1 for row in items if row.status == "sent")
        batch.failed_count = sum(1 for row in items if row.status == "failed")
        batch.skipped_count = sum(1 for row in items if row.status == "skipped")
        self._repo.touch(batch)

    def enqueue(
        self,
        ctx: TenantContext,
        *,
        month: str,
        company_id: UUID | None = None,
        resend: bool = False,
        retry_failed: bool = False,
    ) -> dict:
        month_key = self._normalize_month(month)
        if company_id is not None:
            self._slips.ensure_company_access(ctx, company_id, module_key="payroll")
        for active in self._repo.active_batches(ctx, month_key):
            if self._overlaps(active, company_id):
                raise ConflictException("A payslip send is already queued for this month")

        slips = self._slips_for_month(ctx, month_key, company_id)
        if retry_failed:
            latest_failed = {
                item.payslip_id
                for item in self._repo.latest_items_for_month(ctx, month_key, company_id)
                if item.status == "failed"
            }
            slips = [
                slip
                for slip in slips
                if slip.delivery_status == "failed" or slip.id in latest_failed
            ]
        if not slips:
            raise ValidationException(
                "No failed payslip emails to retry" if retry_failed else "No payslips found for this month"
            )

        first = slips[0]
        batch_company = company_id or ctx.company_id or first.company_id
        batch_branch = ctx.branch_id or first.branch_id
        batch = self._repo.create_batch(
            ctx,
            company_id=batch_company,
            branch_id=batch_branch,
            month_key=month_key,
            entity_scope="one" if company_id is not None else "all",
            target_company_id=company_id,
            resend=bool(resend),
            status="queued",
        )

        queued = 0
        for slip in slips:
            emp = self._employee(slip.employee_id)
            email = str(getattr(emp, "email", "") or "").strip() if emp is not None else ""
            code = (slip.payslip_json or {}).get("employee_code") if isinstance(slip.payslip_json, dict) else None
            name = (slip.payslip_json or {}).get("employee_name") if isinstance(slip.payslip_json, dict) else None
            emp_block = (
                (slip.payslip_json or {}).get("employee")
                if isinstance(slip.payslip_json, dict)
                else None
            )
            if isinstance(emp_block, dict):
                code = emp_block.get("code") or code
                name = emp_block.get("name") or name
            if emp is not None:
                code = code or emp.employee_code
                name = name or f"{emp.first_name} {emp.last_name}".strip()
            item_status, reason = classify_send_item(
                slip_status=slip.status,
                delivery_status=slip.delivery_status,
                email=email,
                resend=resend,
                retry_failed_only=retry_failed,
            )
            if item_status == "queued":
                queued += 1
            self._repo.create_item(
                ctx,
                company_id=slip.company_id,
                branch_id=slip.branch_id,
                batch_id=batch.id,
                payslip_id=slip.id,
                employee_id=slip.employee_id,
                month_key=month_key,
                employee_code=str(code or "") or None,
                employee_name=str(name or "") or None,
                entity_name=self._org.company_name(slip.company_id) or None,
                recipient_email=email or None,
                status=item_status,
                last_error=reason,
            )

        self._refresh_counts(batch)
        if queued == 0:
            batch.status = "completed"
            batch.finished_at = _utcnow()
            self._repo.touch(batch)

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payslip_send_batch",
            entity_id=batch.id,
            operation="enqueue",
            performed_by=ctx.user_id,
            new_value={
                "month": month_key,
                "company_id": str(company_id) if company_id else None,
                "scope": batch.entity_scope,
                "resend": bool(resend),
                "retry_failed": bool(retry_failed),
                "queued": queued,
            },
        )
        return self.batch_payload(batch)

    def batch_payload(self, batch: PayPayslipSendBatch) -> dict:
        return {
            "id": str(batch.id),
            "month": batch.month_key,
            "entity_scope": batch.entity_scope,
            "company_id": str(batch.target_company_id) if batch.target_company_id else None,
            "resend": bool(batch.resend),
            "status": batch.status,
            "total_count": batch.total_count,
            "queued_count": batch.queued_count,
            "sent_count": batch.sent_count,
            "failed_count": batch.failed_count,
            "skipped_count": batch.skipped_count,
            "error_message": batch.error_message,
            "started_at": batch.started_at.isoformat() if batch.started_at else None,
            "finished_at": batch.finished_at.isoformat() if batch.finished_at else None,
        }

    def get_batch(self, ctx: TenantContext, batch_id: UUID) -> dict:
        batch = self._repo.get_batch(ctx, batch_id)
        if batch is None:
            raise NotFoundException("Send batch not found")
        return self.batch_payload(batch)

    def month_status(
        self,
        ctx: TenantContext,
        *,
        month: str,
        company_id: UUID | None = None,
    ) -> dict:
        month_key = self._normalize_month(month)
        if company_id is not None:
            self._slips.ensure_company_access(ctx, company_id, module_key="payroll")
        slips = self._slips_for_month(ctx, month_key, company_id)
        latest: dict[UUID, object] = {}
        for item in self._repo.latest_items_for_month(ctx, month_key, company_id):
            latest.setdefault(item.payslip_id, item)

        rows = []
        counts = {
            "not_sent": 0,
            "queued": 0,
            "sending": 0,
            "sent": 0,
            "failed": 0,
            "skipped": 0,
            "total": 0,
        }
        for slip in slips:
            item = latest.get(slip.id)
            status = display_send_status(
                delivery_status=slip.delivery_status,
                item_status=getattr(item, "status", None),
            )
            counts[status] = counts.get(status, 0) + 1
            counts["total"] += 1
            emp = self._employee(slip.employee_id)
            meta = slip.payslip_json if isinstance(slip.payslip_json, dict) else {}
            emp_block = meta.get("employee") if isinstance(meta.get("employee"), dict) else {}
            rows.append(
                {
                    "payslip_id": str(slip.id),
                    "employee_id": str(slip.employee_id),
                    "employee_code": str(
                        emp_block.get("code")
                        or meta.get("employee_code")
                        or (emp.employee_code if emp is not None else "")
                        or ""
                    ),
                    "employee_name": str(
                        emp_block.get("name")
                        or meta.get("employee_name")
                        or (
                            f"{emp.first_name} {emp.last_name}".strip()
                            if emp is not None
                            else ""
                        )
                    ),
                    "company_id": str(slip.company_id),
                    "entity_name": self._org.company_name(slip.company_id),
                    "email": getattr(item, "recipient_email", None)
                    or (str(emp.email) if emp is not None else None),
                    "status": status,
                    "last_error": getattr(item, "last_error", None),
                    "sent_at": item.sent_at.isoformat() if item is not None and item.sent_at else None,
                    "delivery_status": slip.delivery_status,
                }
            )

        batches = [
            self.batch_payload(batch)
            for batch in self._repo.list_batches_for_month(ctx, month_key)
            if company_id is None
            or batch.entity_scope == "all"
            or batch.target_company_id == company_id
        ]
        active = next((row for row in batches if row["status"] in {"queued", "running"}), None)
        return {
            "month": month_key,
            "company_id": str(company_id) if company_id else None,
            "counts": counts,
            "active_batch": active,
            "latest_batch": batches[0] if batches else None,
            "rows": rows,
        }

    def kick(self, batch_id: UUID | None = None) -> None:
        try:
            from modules.payroll.tasks import drain_payslip_send_queue, process_payslip_send_batch

            if batch_id is not None:
                process_payslip_send_batch.delay(str(batch_id))
            else:
                drain_payslip_send_queue.delay()
        except Exception:
            pass
        # Always drain locally too: delay() can succeed with no worker listening.
        import threading

        target_id = str(batch_id) if batch_id is not None else None

        def _run() -> None:
            from database.session import SessionLocal

            db = SessionLocal()
            try:
                service = PayslipSendService(db)
                if target_id:
                    service.process_batch(UUID(target_id))
                else:
                    service.drain()
            finally:
                db.close()

        threading.Thread(target=_run, name="payslip-send-drain", daemon=True).start()

    def drain(self) -> dict:
        self._requeue_stale()
        processed = 0
        for batch in self._repo.drainable_batches():
            self.process_batch(batch.id)
            processed += 1
        return {"status": "ok", "batches": processed}

    def _requeue_stale(self) -> None:
        cutoff = _utcnow() - _STALE_SENDING
        rows = list(
            self._db.scalars(
                select(PayPayslipSendItem).where(
                    PayPayslipSendItem.is_deleted.is_(False),
                    PayPayslipSendItem.status == "sending",
                    PayPayslipSendItem.updated_at < cutoff,
                )
            ).all()
        )
        for item in rows:
            if item.notification_event_id and self._settle_async_item(item):
                continue
            item.status = "queued"
            item.last_error = "Send timed out; queued again"
            self._repo.touch(item)
        if rows:
            self._db.commit()

    def _settle_async_item(self, item) -> bool:
        event = self._db.get(NtfEvent, item.notification_event_id)
        if event is None:
            return False
        if event.status == "sent":
            self._mark_sent(item)
            return True
        if event.status == "failed":
            delivery = self._db.scalar(
                select(NtfDelivery).where(NtfDelivery.event_id == event.id)
            )
            self._mark_failed(item, (delivery.provider_response if delivery else None) or "Email failed")
            return True
        return False

    def process_batch(self, batch_id: UUID) -> dict:
        batch = self._repo.get_batch_by_id(batch_id)
        if batch is None:
            return {"status": "missing"}
        if batch.status == "completed":
            return {"status": "completed", "batch_id": str(batch.id)}

        batch.status = "running"
        batch.started_at = batch.started_at or _utcnow()
        batch.error_message = None
        self._repo.touch(batch)
        self._db.commit()

        ctx = _worker_ctx(batch)
        try:
            while True:
                item = self._db.scalar(
                    select(PayPayslipSendItem)
                    .where(
                        PayPayslipSendItem.batch_id == batch.id,
                        PayPayslipSendItem.is_deleted.is_(False),
                        PayPayslipSendItem.status == "queued",
                    )
                    .order_by(PayPayslipSendItem.created_at.asc())
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
                if item is None:
                    sending = [
                        row
                        for row in self._repo.items_for_batch(batch.id)
                        if row.status == "sending"
                    ]
                    for row in sending:
                        self._settle_async_item(row)
                    still_open = any(
                        row.status in {"queued", "sending"}
                        for row in self._repo.items_for_batch(batch.id)
                    )
                    if still_open:
                        self._refresh_counts(batch)
                        self._db.commit()
                        return {"status": "waiting", "batch_id": str(batch.id)}
                    break
                self._process_item(ctx, batch, item)
                self._refresh_counts(batch)
                self._db.commit()

            self._refresh_counts(batch)
            batch.status = "completed"
            batch.finished_at = _utcnow()
            self._repo.touch(batch)
            self._audit.log_entity_change(
                tenant_id=batch.tenant_id,
                entity_name="pay_payslip_send_batch",
                entity_id=batch.id,
                operation="complete",
                performed_by=batch.created_by,
                new_value={
                    "sent": batch.sent_count,
                    "failed": batch.failed_count,
                    "skipped": batch.skipped_count,
                },
            )
            self._db.commit()
            return {"status": "completed", "batch_id": str(batch.id)}
        except Exception as exc:  # noqa: BLE001 - keep remaining items queued
            self._db.rollback()
            batch = self._repo.get_batch_by_id(batch_id)
            if batch is not None:
                batch.status = "queued"
                batch.error_message = str(exc)[:500]
                self._repo.touch(batch)
                self._db.commit()
            return {"status": "queued", "batch_id": str(batch_id), "error": str(exc)[:200]}

    def _process_item(self, ctx: TenantContext, batch: PayPayslipSendBatch, item) -> None:
        item.status = "sending"
        item.attempt_count = int(item.attempt_count or 0) + 1
        item.last_error = None
        self._repo.touch(item)
        self._db.commit()

        try:
            slip = self._slips.get(ctx, item.payslip_id)
            if slip is None or slip.status == "void":
                item.status = "skipped"
                item.last_error = "Payslip is no longer available"
                self._repo.touch(item)
                return
            email = (item.recipient_email or "").strip()
            if not email or "@" not in email:
                item.status = "skipped"
                item.last_error = "Employee email is missing"
                self._repo.touch(item)
                return

            pdf = self._pdf_for_slip(slip)
            month_label = _month_label(batch.month_key)
            entity = item.entity_name or self._org.company_name(slip.company_id) or "Company"
            name = item.employee_name or "Employee"
            event = self._notify.send_email(
                tenant_id=batch.tenant_id,
                to_address=email,
                subject=f"Salary slip for {month_label} — {entity}",
                body_html=(
                    f"<p>Dear {name},</p>"
                    f"<p>Please find attached your salary slip for {month_label} from {entity}.</p>"
                    "<p>This is a system-generated email.</p>"
                ),
                event_type="payroll.payslip.email",
                payload_json={
                    "payslip_id": str(slip.id),
                    "month": batch.month_key,
                    "employee_id": str(slip.employee_id),
                },
                created_by=batch.created_by,
                attachments=[
                    {
                        "filename": f"{slip.document_number or 'payslip'}.pdf",
                        "content_base64": base64.b64encode(pdf).decode("ascii"),
                        "content_type": "application/pdf",
                    }
                ],
            )
            item.notification_event_id = event.id
            self._db.refresh(event)
            if event.status == "sent":
                self._mark_sent(item, slip)
            elif event.status == "failed":
                delivery = self._db.scalar(
                    select(NtfDelivery).where(NtfDelivery.event_id == event.id)
                )
                self._mark_failed(
                    item,
                    (delivery.provider_response if delivery else None) or "Email failed",
                    slip,
                )
            else:
                item.status = "sending"
                self._repo.touch(item)
        except Exception as exc:  # noqa: BLE001 - isolate one employee from the rest
            slip = self._slips.get(ctx, item.payslip_id)
            self._mark_failed(item, str(exc)[:500], slip)

    def _mark_sent(self, item, slip: PayPayslip | None = None) -> None:
        item.status = "sent"
        item.sent_at = _utcnow()
        item.last_error = None
        self._repo.touch(item)
        if slip is None:
            slip = self._db.get(PayPayslip, item.payslip_id)
        if slip is not None:
            slip.delivery_status = "emailed"
            slip.updated_at = _utcnow()
            slip.version = int(slip.version or 1) + 1
            self._db.flush()
        self._audit.log_entity_change(
            tenant_id=item.tenant_id,
            entity_name="pay_payslip",
            entity_id=item.payslip_id,
            operation="email",
            performed_by=item.created_by,
            new_value={"delivery_status": "emailed", "to": item.recipient_email},
        )

    def _mark_failed(self, item, error: str, slip: PayPayslip | None = None) -> None:
        item.status = "failed"
        item.last_error = (error or "Email failed")[:500]
        self._repo.touch(item)
        if slip is None:
            slip = self._db.get(PayPayslip, item.payslip_id)
        if slip is not None and slip.delivery_status != "emailed":
            slip.delivery_status = "failed"
            slip.updated_at = _utcnow()
            slip.version = int(slip.version or 1) + 1
            self._db.flush()
        self._audit.log_entity_change(
            tenant_id=item.tenant_id,
            entity_name="pay_payslip",
            entity_id=item.payslip_id,
            operation="email_failed",
            performed_by=item.created_by,
            new_value={"delivery_status": "failed", "error": item.last_error},
        )

    def _pdf_for_slip(self, slip: PayPayslip) -> bytes:
        company = self._org.company(slip.company_id)
        address = []
        if company is not None:
            address = [
                part
                for part in (
                    company.address_line1,
                    company.address_line2,
                    ", ".join(
                        p
                        for p in (company.city, company.state_name, company.postal_code)
                        if p
                    ),
                )
                if part
            ]
        emp = self._employee(slip.employee_id)
        profile = self._db.scalar(
            select(HrEmployeeProfile).where(
                HrEmployeeProfile.employee_id == slip.employee_id,
                HrEmployeeProfile.is_deleted.is_(False),
            )
        )
        employment = self._db.scalar(
            select(HrEmployment)
            .where(
                HrEmployment.employee_id == slip.employee_id,
                HrEmployment.is_deleted.is_(False),
            )
            .order_by(HrEmployment.created_at.desc())
        )
        dept = None
        if emp is not None and emp.department_id:
            dept = self._db.get(OrgDepartment, emp.department_id)
        branch = self._db.get(OrgBranch, slip.branch_id)
        bank = self._hr.bank_details(slip.employee_id)
        meta = slip.payslip_json if isinstance(slip.payslip_json, dict) else {}
        emp_block = meta.get("employee") if isinstance(meta.get("employee"), dict) else {}
        joining = None
        if emp is not None and emp.date_of_joining:
            joining = emp.date_of_joining.isoformat()
        elif employment is not None and employment.date_of_joining:
            joining = employment.date_of_joining.isoformat()
        fy = None
        try:
            fy = self._payslips._build_fy_summary(slip, joining_date=getattr(emp, "date_of_joining", None))
        except Exception:
            fy = None
        return build_payslip_pdf_bytes(
            slip=slip,
            month_label=_month_label(self._month_key(slip)),
            company={
                "name": (company.legal_name or company.company_name) if company else "",
                "address": address,
                "pan": getattr(company, "tax_number", None) if company else None,
                "tan": getattr(company, "tan_number", None) if company else None,
            },
            employee={
                "name": emp_block.get("name")
                or (f"{emp.first_name} {emp.last_name}".strip() if emp is not None else ""),
                "code": emp_block.get("code") or (emp.employee_code if emp is not None else ""),
                "designation": emp.designation if emp is not None else "",
                "department": dept.department_name if dept is not None else "",
                "employment_type": employment.employment_type if employment is not None else "",
                "location": (employment.work_location_text if employment is not None else None)
                or (branch.branch_name if branch is not None else ""),
                "joining_date": joining or "",
                "uan": getattr(profile, "uan_number", None) if profile is not None else "",
                "pan": getattr(profile, "pan_number", None) if profile is not None else "",
                "bank_account": _mask_account(bank.get("account_number")),
                "bank_name": bank.get("bank_name") or "",
                "ifsc": bank.get("ifsc") or "",
            },
            fy_summary=fy,
        )
