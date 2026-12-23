"""Create and complete Accounts invoice generation tasks from Billing GRNs."""

from __future__ import annotations

import re
from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from core.exceptions import ConflictException, ForbiddenException, NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.user_repository import UserRepository
from modules.procurement.adapters.master_data_adapter import ProcurementMasterDataAdapter
from modules.procurement.models.grn_doc_split import ProcGrnDocSplit
from modules.procurement.models.invoice_generation_task import ProcInvoiceGenerationTask
from modules.procurement.models.order import ProcOrderHeader, ProcOrderLine
from modules.procurement.models.receipt_batch import ProcOrderReceiptBatch
from modules.procurement.repository.invoice_generation_task_repository import (
    ProcInvoiceGenerationTaskRepository,
)
from modules.procurement.service.approval_step_owner_service import ProcApprovalStepOwnerService
from modules.procurement.service.procurement_module_admin import ProcurementModuleAdminService

INVOICE_STEP_KEY = "invoice_generation"


class ProcInvoiceGenerationTaskService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = ProcInvoiceGenerationTaskRepository(db)
        self._owners = ProcApprovalStepOwnerService(db)
        self._admin = ProcurementModuleAdminService(db)
        self._users = UserRepository(db)

    def _resolve_user_names(
        self, tenant_id: UUID, user_ids: set[UUID]
    ) -> dict[UUID, str]:
        names: dict[UUID, str] = {}
        for user_id in user_ids:
            if user_id is None:
                continue
            user = self._users.get_by_id(tenant_id, user_id)
            if user and user.display_name:
                names[user_id] = user.display_name
        return names

    def create_for_billing_receipt(
        self,
        ctx: TenantContext,
        *,
        order_id: UUID,
        receipt_batch_id: UUID,
        items_summary: str = "",
        vendor_name: str = "",
        customer_name: str = "",
        grn_number: str = "",
        billing_quantity: float | None = None,
        billing_amount: float | None = None,
        assignee_user_ids: list[UUID] | None = None,
    ) -> list[ProcInvoiceGenerationTask]:
        order = self._db.scalars(
            select(ProcOrderHeader)
            .where(ProcOrderHeader.id == order_id)
            .options(selectinload(ProcOrderHeader.lines))
        ).first()
        if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
            raise NotFoundException("Purchase order not found")

        batch = self._db.get(ProcOrderReceiptBatch, receipt_batch_id)
        if (
            batch is None
            or batch.is_deleted
            or batch.tenant_id != ctx.tenant_id
            or batch.order_header_id != order_id
        ):
            raise NotFoundException("Receipt batch not found")

        owner_ids = self._owners.list_user_ids(ctx, INVOICE_STEP_KEY)
        if not owner_ids:
            raise ConflictException(
                "No Invoice generation approvers configured. Assign Accounts users under Approvers."
            )

        # Billing UI must pick recipients. Server-side GRN auto-create without a
        # picker must not fan out to every configured Invoice generation owner.
        if assignee_user_ids is None:
            return []
        selected: list[UUID] = []
        seen: set[UUID] = set()
        for uid in assignee_user_ids:
            if uid in seen:
                continue
            seen.add(uid)
            selected.append(uid)
        if not selected:
            raise ConflictException(
                "Select at least one Invoice generation user to receive the request."
            )
        owner_set = set(owner_ids)
        invalid = [uid for uid in selected if uid not in owner_set]
        if invalid:
            raise ConflictException(
                "Selected users must be configured under Approvers → Invoice generation."
            )
        owner_ids = selected

        po_number = (order.company_po_number or order.document_number or "").strip()
        override_grn = (grn_number or "").strip()
        batch_grn = (batch.grn_number or order.current_grn_number or "").strip()
        grn_label = (override_grn or batch_grn)[:80]
        summary = (items_summary or "").strip()[:500]
        vendor = (vendor_name or "").strip()[:255]
        customer = (customer_name or "").strip()[:255]
        company_id = order.company_id
        branch_id = order.branch_id
        if company_id is None or branch_id is None:
            raise ConflictException("Purchase order is missing company/branch scope")

        bill_qty = (
            float(billing_quantity)
            if billing_quantity is not None and float(billing_quantity) >= 0
            else None
        )
        bill_amt = (
            float(billing_amount)
            if billing_amount is not None and float(billing_amount) >= 0
            else None
        )
        specs = self._item_job_specs(
            ctx,
            order,
            receipt_batch_id=receipt_batch_id,
            po_number=po_number,
            grn_label=grn_label,
            fallback_summary=summary,
            fallback_qty=bill_qty,
            fallback_amount=bill_amt,
        )
        created: list[ProcInvoiceGenerationTask] = []
        newly_created: list[ProcInvoiceGenerationTask] = []
        for user_id in owner_ids:
            rows, born = self._sync_split_jobs(
                ctx,
                order=order,
                receipt_batch_id=receipt_batch_id,
                assigned_user_id=user_id,
                specs=specs,
                vendor=vendor,
                customer=customer,
                grn_label=grn_label,
                po_number=po_number,
            )
            created.extend(rows)
            newly_created.extend(born)

        if newly_created:
            self._notify_assignees(
                ctx,
                order=order,
                tasks=newly_created,
                po_number=po_number,
            )
        return created

    def _item_job_specs(
        self,
        ctx: TenantContext,
        order: ProcOrderHeader,
        *,
        receipt_batch_id: UUID,
        po_number: str,
        grn_label: str,
        fallback_summary: str,
        fallback_qty: float | None,
        fallback_amount: float | None,
    ) -> list[dict]:
        from modules.procurement.service.scm_fulfillment_service import ScmFulfillmentService

        po_label = po_number or grn_label or "Billing"
        lines = {
            ln.id: ln
            for ln in (order.lines or [])
            if not getattr(ln, "is_deleted", False)
        }
        fulfillment = ScmFulfillmentService(self._db)
        splits = fulfillment.list_doc_splits(
            order_header_id=order.id,
            receipt_batch_id=receipt_batch_id,
        )
        if not splits:
            order_splits = fulfillment.list_doc_splits(order_header_id=order.id)
            splits = [
                row
                for row in order_splits
                if row.receipt_batch_id is None or row.receipt_batch_id == receipt_batch_id
            ] or order_splits
        if not splits:
            qty = fallback_qty
            amt = fallback_amount
            if qty is None and fallback_summary:
                parsed = [
                    float(m)
                    for m in re.findall(r"\((\d+(?:\.\d+)?)\)", fallback_summary)
                    if float(m) > 0
                ]
                if parsed:
                    qty = round(sum(parsed), 4)
            scm_qty, scm_amt = self.billing_totals_for_batch(
                ctx,
                order_id=order.id,
                receipt_batch_id=receipt_batch_id,
            )
            if (qty is None or qty <= 0) and scm_qty > 1e-9:
                qty = scm_qty
                if amt is None or amt <= 0:
                    amt = scm_amt
            if qty is not None and (amt is None or amt <= 0) and scm_amt > 0 and scm_qty > 1e-9:
                amt = round(scm_amt * (float(qty) / scm_qty), 2)
            return [
                {
                    "split_id": None,
                    "title": f"Invoice generation · {po_label}"[:255],
                    "summary": (fallback_summary or "")[:500],
                    "qty": qty,
                    "amt": amt,
                }
            ]

        specs: list[dict] = []
        for split in splits:
            line = lines.get(split.order_line_id)
            name = (
                (getattr(line, "product_name", None) or getattr(line, "product_code", None) or "")
                if line is not None
                else ""
            ).strip() or "Item"
            qty = float(split.quantity or 0)
            amt = None
            if line is not None:
                ordered = float(getattr(line, "quantity", 0) or 0)
                line_total = float(getattr(line, "line_total", 0) or 0)
                unit = (
                    (line_total / ordered)
                    if ordered > 1e-9
                    else float(getattr(line, "unit_cost", 0) or 0)
                )
                if qty > 0 and unit > 0:
                    amt = round(qty * unit, 2)
            summary = f"{name} ({qty:g})"[:500]
            title = f"Invoice generation · {po_label} · {name}"[:255]
            specs.append(
                {
                    "split_id": split.id,
                    "title": title,
                    "summary": summary,
                    "qty": qty if qty > 0 else None,
                    "amt": amt,
                }
            )
        return specs or [
            {
                "split_id": None,
                "title": f"Invoice generation · {po_label}"[:255],
                "summary": (fallback_summary or "")[:500],
                "qty": fallback_qty,
                "amt": fallback_amount,
            }
        ]

    def _apply_item_job_fields(
        self,
        row: ProcInvoiceGenerationTask,
        spec: dict,
        *,
        vendor: str,
        customer: str,
        grn_label: str,
        po_number: str,
        user_id: UUID | None,
    ) -> None:
        row.title = spec["title"]
        row.grn_doc_split_id = spec["split_id"]
        row.grn_number = grn_label
        row.purchase_order_number = po_number[:100]
        row.vendor_name = vendor
        row.customer_name = customer
        row.items_summary = spec["summary"]
        row.requested_by = user_id
        row.updated_by = user_id
        if spec["qty"] is not None:
            row.invoice_quantity = spec["qty"]
        if spec["amt"] is not None:
            row.invoice_amount = spec["amt"]

    def _sync_split_jobs(
        self,
        ctx: TenantContext,
        *,
        order: ProcOrderHeader,
        receipt_batch_id: UUID,
        assigned_user_id: UUID,
        specs: list[dict],
        vendor: str,
        customer: str,
        grn_label: str,
        po_number: str,
    ) -> tuple[list[ProcInvoiceGenerationTask], list[ProcInvoiceGenerationTask]]:
        """One pending My Jobs row per GRN item split. Never reuse a claimed row."""
        existing_rows = [
            row
            for row in self._repo.list_for_batch(ctx, receipt_batch_id=receipt_batch_id)
            if row.assigned_user_id == assigned_user_id and row.status == "pending"
        ]
        by_split: dict[UUID, ProcInvoiceGenerationTask] = {}
        unmatched: list[ProcInvoiceGenerationTask] = []
        for row in existing_rows:
            sid = getattr(row, "grn_doc_split_id", None)
            if sid is not None:
                by_split[sid] = row
            else:
                unmatched.append(row)
        used: set[UUID] = set()
        keep_split_ids = {spec["split_id"] for spec in specs if spec["split_id"] is not None}
        created: list[ProcInvoiceGenerationTask] = []
        newly_created: list[ProcInvoiceGenerationTask] = []
        for spec in specs:
            sid = spec["split_id"]
            row = by_split.get(sid) if sid is not None else None
            if row is None and unmatched:
                row = unmatched.pop(0)
            if row is not None and row.id in used:
                row = None
            if row is not None:
                used.add(row.id)
                self._apply_item_job_fields(
                    row,
                    spec,
                    vendor=vendor,
                    customer=customer,
                    grn_label=grn_label,
                    po_number=po_number,
                    user_id=ctx.user_id,
                )
                if sid is not None:
                    by_split[sid] = row
                created.append(row)
                self._db.flush()
                continue
            short = str(uuid4()).replace("-", "")[:8].upper()
            saved = self._repo.add(
                ProcInvoiceGenerationTask(
                    id=uuid4(),
                    tenant_id=ctx.tenant_id,
                    company_id=order.company_id,
                    branch_id=order.branch_id,
                    task_code=f"INV-{short}",
                    title=spec["title"],
                    status="pending",
                    order_header_id=order.id,
                    receipt_batch_id=receipt_batch_id,
                    grn_doc_split_id=sid,
                    grn_number=grn_label,
                    purchase_order_number=po_number[:100],
                    vendor_name=vendor,
                    customer_name=customer,
                    items_summary=spec["summary"],
                    assigned_user_id=assigned_user_id,
                    requested_by=ctx.user_id,
                    invoice_quantity=spec["qty"],
                    invoice_amount=spec["amt"],
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
            used.add(saved.id)
            if sid is not None:
                by_split[sid] = saved
            created.append(saved)
            newly_created.append(saved)
        now = datetime.now(timezone.utc)
        if keep_split_ids:
            for row in existing_rows:
                if row.id in used:
                    continue
                if row.grn_doc_split_id and row.grn_doc_split_id not in keep_split_ids:
                    row.is_deleted = True
                    row.deleted_at = now
                    row.deleted_by = ctx.user_id
                    row.updated_by = ctx.user_id
        return created, newly_created

    def _po_print_email_attachments(
        self, ctx: TenantContext, order_id: UUID
    ) -> list[dict]:
        import base64

        from modules.crm.service.attachment_service import AttachmentService
        from modules.procurement.adapters.crm_adapter import ProcurementCrmAdapter

        attachment_svc = AttachmentService(self._db)
        rows = ProcurementCrmAdapter(self._db).list_attachments(
            ctx,
            entity_filters=[("purchase_order", order_id)],
        )
        preferred = sorted(
            rows,
            key=lambda row: 0 if (row.category or "").lower() == "po_pdf" else 1,
        )
        for row in preferred:
            name = (row.file_name or "").lower()
            ctype = (row.content_type or "").lower()
            if "pdf" not in ctype and not name.endswith(".pdf"):
                continue
            try:
                download = attachment_svc.resolve_download(ctx, row.id)
            except Exception:  # noqa: BLE001
                continue
            raw = download.content
            if raw is None and download.path is not None:
                raw = download.path.read_bytes()
            if not raw:
                continue
            return [
                {
                    "filename": row.file_name or "Purchase_Order.pdf",
                    "content_base64": base64.b64encode(raw).decode("ascii"),
                    "content_type": row.content_type or "application/pdf",
                }
            ]
        return []

    def _notify_assignees(
        self,
        ctx: TenantContext,
        *,
        order: ProcOrderHeader,
        tasks: list[ProcInvoiceGenerationTask],
        po_number: str,
    ) -> None:
        from modules.procurement.domain.approval_step_owners import APPROVAL_STEP_CATALOG
        from modules.procurement.service.proc_email_notification_service import (
            ProcEmailNotificationService,
        )

        label, _team = APPROVAL_STEP_CATALOG.get(
            INVOICE_STEP_KEY, ("Invoice generation", "accounts")
        )
        attachments = self._po_print_email_attachments(ctx, order.id)
        recipient_ids = [task.assigned_user_id for task in tasks if task.assigned_user_id]
        try:
            ProcEmailNotificationService(self._db).notify_step_approvers(
                tenant_id=ctx.tenant_id,
                recipient_user_ids=recipient_ids,
                approval_type=label,
                record_title=f"{label} · {po_number or 'PO'}",
                requested_by=ctx.user_id,
                remarks="Billing GRN saved — fill invoice details in Finance My Jobs",
                jobs_path="/finance/my-jobs",
                attachments=attachments or None,
            )
        except Exception:  # noqa: BLE001
            pass

    def list_my_tasks(
        self,
        ctx: TenantContext,
        *,
        status: str | None = "pending",
    ) -> list[ProcInvoiceGenerationTask]:
        if ctx.user_id is None:
            return []
        rows = self._repo.list_for_assignee(ctx, user_id=ctx.user_id, status=status)
        if status == "pending" and self._expand_pending_item_jobs(ctx, rows):
            self._db.flush()
            return self._repo.list_for_assignee(ctx, user_id=ctx.user_id, status=status)
        return rows

    def _expand_pending_item_jobs(
        self,
        ctx: TenantContext,
        rows: list[ProcInvoiceGenerationTask],
    ) -> bool:
        changed = False
        seen: set[tuple[UUID, UUID, UUID]] = set()
        for row in rows:
            key = (row.order_header_id, row.receipt_batch_id, row.assigned_user_id)
            if key in seen:
                continue
            seen.add(key)
            order = self._db.scalars(
                select(ProcOrderHeader)
                .where(ProcOrderHeader.id == row.order_header_id)
                .options(selectinload(ProcOrderHeader.lines))
            ).first()
            if order is None:
                continue
            specs = self._item_job_specs(
                ctx,
                order,
                receipt_batch_id=row.receipt_batch_id,
                po_number=row.purchase_order_number or "",
                grn_label=row.grn_number or "",
                fallback_summary=row.items_summary or "",
                fallback_qty=float(row.invoice_quantity) if row.invoice_quantity is not None else None,
                fallback_amount=float(row.invoice_amount) if row.invoice_amount is not None else None,
            )
            if len(specs) <= 1:
                continue
            synced, born = self._sync_split_jobs(
                ctx,
                order=order,
                receipt_batch_id=row.receipt_batch_id,
                assigned_user_id=row.assigned_user_id,
                specs=specs,
                vendor=row.vendor_name or "",
                customer=row.customer_name or "",
                grn_label=row.grn_number or "",
                po_number=row.purchase_order_number or "",
            )
            if born or len(synced) > 1:
                changed = True
        return changed

    def get_for_actor(
        self, ctx: TenantContext, task_id: UUID
    ) -> ProcInvoiceGenerationTask:
        """Assignee (or Procurement admin) may load a single invoice job."""
        task = self._repo.get(ctx, task_id)
        if task is None:
            raise NotFoundException("Invoice generation task not found")
        if ctx.user_id is None:
            raise ForbiddenException("Authentication required")
        if (
            task.assigned_user_id == ctx.user_id
            or self._admin.is_admin(ctx)
            or self._has_order_read(ctx)
        ):
            return task
        raise ForbiddenException("This invoice generation job is not assigned to you")

    def can_view_order_documents(self, ctx: TenantContext, order_id: UUID) -> bool:
        """PO/GRN PDFs for an invoice job without granting Procurement module access."""
        if self._has_order_read(ctx):
            return True
        if ctx.user_id is None:
            return False
        return self._repo.assignee_has_task_on_order(
            ctx, user_id=ctx.user_id, order_header_id=order_id
        )

    def _has_order_read(self, ctx: TenantContext) -> bool:
        from modules.foundation.dependencies import _module_assignment_unlocks
        from modules.foundation.service.rbac_service import RBACService

        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return True
        if ctx.user_id is None:
            return False
        if RBACService(self._db).has_permission(
            ctx.user_id, ctx.tenant_id, "procurement.order:read"
        ):
            return True
        return _module_assignment_unlocks(self._db, ctx, "procurement.order:read")

    def list_for_order(
        self,
        ctx: TenantContext,
        *,
        order_id: UUID,
    ) -> list[ProcInvoiceGenerationTask]:
        order = self._db.get(ProcOrderHeader, order_id)
        if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
            raise NotFoundException("Purchase order not found")
        return self._repo.list_for_order(ctx, order_header_id=order_id)

    def list_for_tenant(
        self,
        ctx: TenantContext,
        *,
        status: str | None = None,
        limit: int = 200,
    ) -> list[ProcInvoiceGenerationTask]:
        """SCM Billing sync: open / recent invoice tasks (not assignee-scoped)."""
        return self._repo.list_for_tenant(ctx, status=status, limit=limit)

    def get_for_batch_prefill(
        self,
        ctx: TenantContext,
        *,
        receipt_batch_id: UUID,
    ) -> ProcInvoiceGenerationTask | None:
        rows = self._repo.list_for_batch(ctx, receipt_batch_id=receipt_batch_id)
        completed = [row for row in rows if row.status == "completed"]
        if completed:
            return completed[0]
        pending = [row for row in rows if row.status == "pending"]
        if pending:
            return pending[0]
        return rows[0] if rows else None

    def billing_totals_for_batch(
        self,
        ctx: TenantContext,
        *,
        order_id: UUID,
        receipt_batch_id: UUID,
    ) -> tuple[float, float]:
        """Sum Billing disposition qty and amount from the SCM GRN batch."""
        batch = (
            self._db.query(ProcOrderReceiptBatch)
            .options(selectinload(ProcOrderReceiptBatch.lines))
            .filter(
                ProcOrderReceiptBatch.id == receipt_batch_id,
                ProcOrderReceiptBatch.tenant_id == ctx.tenant_id,
                ProcOrderReceiptBatch.is_deleted.is_(False),
            )
            .first()
        )
        if batch is None or batch.order_header_id != order_id:
            return 0.0, 0.0

        batch_lines = [
            ln
            for ln in (batch.lines or [])
            if not getattr(ln, "is_deleted", False)
        ]
        if not batch_lines:
            return 0.0, 0.0

        order_line_ids = [ln.order_line_id for ln in batch_lines]
        order_lines = (
            self._db.query(ProcOrderLine)
            .filter(
                ProcOrderLine.id.in_(order_line_ids),
                ProcOrderLine.tenant_id == ctx.tenant_id,
                ProcOrderLine.is_deleted.is_(False),
            )
            .all()
        )
        by_id = {ln.id: ln for ln in order_lines}

        def _line_amount(order_line_id, bill_qty: float) -> float:
            ol = by_id.get(order_line_id)
            if ol is None:
                return 0.0
            ordered = float(getattr(ol, "quantity", 0) or 0)
            line_total = float(getattr(ol, "line_total", 0) or 0)
            unit_cost = float(getattr(ol, "unit_cost", 0) or 0)
            unit_net = (line_total / ordered) if ordered > 1e-9 else unit_cost
            return bill_qty * unit_net

        qty_total = 0.0
        amount_total = 0.0
        for bl in batch_lines:
            bill_qty = float(getattr(bl, "billing_quantity", 0) or 0)
            if bill_qty <= 1e-9 and getattr(bl, "billing", True):
                # Older batches may only flip billing without a split qty.
                bill_qty = float(getattr(bl, "quantity", 0) or 0)
            if bill_qty <= 1e-9:
                continue
            qty_total += bill_qty
            amount_total += _line_amount(bl.order_line_id, bill_qty)

        # Stock / delivery-challan path: GRN wave often has billing_quantity = 0.
        # Fall back to received qty so Accounts still sees totals on the job.
        if qty_total <= 1e-9:
            for bl in batch_lines:
                recv_qty = float(getattr(bl, "quantity", 0) or 0)
                if recv_qty <= 1e-9:
                    continue
                qty_total += recv_qty
                amount_total += _line_amount(bl.order_line_id, recv_qty)

        return round(qty_total, 4), round(amount_total, 4)

    def list_source_documents(self, ctx: TenantContext, order_id: UUID) -> list[dict]:
        """OVF-connect files plus documents uploaded while creating the PO."""
        from modules.procurement.adapters.crm_adapter import ProcurementCrmAdapter
        from modules.procurement.service.scm_handoff_service import ScmHandoffService

        order = self._db.get(ProcOrderHeader, order_id)
        if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
            return []
        filters: list[tuple[str, UUID]] = [
            (ScmHandoffService.PO_ATTACHMENT_ENTITY, order_id),
        ]
        source_module = (getattr(order, "source_module", None) or "").strip().lower()
        source_type = (getattr(order, "source_document_type", None) or "").strip().lower()
        source_id = getattr(order, "source_document_id", None)
        if source_module == "crm" and source_id is not None:
            if source_type in {"ovf", ""}:
                filters.append((ScmHandoffService.OVF_ATTACHMENT_ENTITY, source_id))
            elif source_type in {"opportunity", "opportunity_service"}:
                filters.append(("opportunity", source_id))
        for linked in getattr(order, "linked_ovf_ids", None) or []:
            try:
                linked_id = linked if isinstance(linked, UUID) else UUID(str(linked))
            except (TypeError, ValueError):
                continue
            pair = (ScmHandoffService.OVF_ATTACHMENT_ENTITY, linked_id)
            if pair not in filters:
                filters.append(pair)
        rows = ProcurementCrmAdapter(self._db).list_attachments(
            ctx,
            entity_filters=filters,
        )
        seen: set[UUID] = set()
        out: list[dict] = []
        for row in rows:
            if row.id in seen:
                continue
            seen.add(row.id)
            out.append(ScmHandoffService._attachment_summary(row))
        return out

    def source_attachment(
        self,
        ctx: TenantContext,
        task_id: UUID,
        attachment_id: UUID,
    ) -> tuple:
        """(path, file_name, content_type, external_url, content) for a source doc."""
        from pathlib import Path

        from core import object_storage
        from core.config import settings
        from modules.procurement.adapters.crm_adapter import ProcurementCrmAdapter

        task = self.get_for_actor(ctx, task_id)
        allowed = {doc["id"] for doc in self.list_source_documents(ctx, task.order_header_id)}
        if attachment_id not in allowed:
            raise NotFoundException("Attachment not found")
        row = ProcurementCrmAdapter(self._db).get_attachment(ctx, attachment_id)
        if row is None:
            raise NotFoundException("Attachment not found")
        stored = (row.file_path or "").strip()
        source = (getattr(row, "source", None) or "upload").strip().lower()
        if source != "upload" or stored.lower().startswith(("http://", "https://")):
            if not stored.lower().startswith(("http://", "https://")):
                raise NotFoundException("Attachment link is missing")
            return None, row.file_name, row.content_type, stored, None
        if object_storage.is_object_uri(stored):
            try:
                content = object_storage.get_bytes(stored)
            except Exception as exc:  # noqa: BLE001
                raise NotFoundException("Attachment file is missing in object storage") from exc
            return None, row.file_name, row.content_type, None, content
        path = Path(stored)
        if not path.is_file():
            candidate = settings.resolved_crm_upload_root / path.name
            if candidate.is_file():
                path = candidate
            else:
                raise NotFoundException("Attachment file is missing on disk")
        return path, row.file_name, row.content_type, None, None

    def serialize(
        self,
        ctx: TenantContext,
        row: ProcInvoiceGenerationTask,
        *,
        requester_names: dict[UUID, str] | None = None,
        lite: bool = False,
    ) -> dict:
        draft_qty = (
            float(row.invoice_quantity) if row.invoice_quantity is not None else None
        )
        draft_amt = float(row.invoice_amount) if row.invoice_amount is not None else None
        requester_id = getattr(row, "requested_by", None) or getattr(row, "created_by", None)
        names = requester_names
        if names is None and requester_id is not None:
            names = self._resolve_user_names(ctx.tenant_id, {requester_id})
        if lite:
            return {
                "id": row.id,
                "task_code": row.task_code,
                "title": row.title,
                "status": row.status,
                "order_header_id": row.order_header_id,
                "receipt_batch_id": row.receipt_batch_id,
                "grn_doc_split_id": getattr(row, "grn_doc_split_id", None),
                "grn_number": row.grn_number or "",
                "purchase_order_number": row.purchase_order_number or "",
                "vendor_name": row.vendor_name or "",
                "customer_name": row.customer_name or "",
                "items_summary": row.items_summary or "",
                "assigned_user_id": row.assigned_user_id,
                "company_id": row.company_id,
                "branch_id": row.branch_id,
                "requested_by_id": requester_id,
                "requested_by_name": (names or {}).get(requester_id) if requester_id else None,
                "invoice_number": row.invoice_number,
                "invoice_date": row.invoice_date,
                "invoice_quantity": draft_qty,
                "invoice_amount": draft_amt,
                "suggested_quantity": draft_qty,
                "suggested_amount": draft_amt,
                "vendor_gstin": None,
                "ovf_id": None,
                "ovf_no": None,
                "document_splits": [],
                "source_documents": [],
                "completed_at": row.completed_at,
                "created_at": row.created_at,
            }
        split_id = getattr(row, "grn_doc_split_id", None)
        if split_id is not None and draft_qty is not None and draft_qty > 0:
            suggested_qty = draft_qty
            suggested_amount = draft_amt if draft_amt is not None else 0.0
        else:
            suggested_qty, suggested_amount = self.billing_totals_for_batch(
                ctx,
                order_id=row.order_header_id,
                receipt_batch_id=row.receipt_batch_id,
            )
            if suggested_qty <= 1e-9 and draft_qty is not None and draft_qty > 0:
                suggested_qty = draft_qty
            if suggested_amount <= 1e-9 and draft_amt is not None and draft_amt > 0:
                suggested_amount = draft_amt
        order = self._db.get(ProcOrderHeader, row.order_header_id)
        ovf_id = None
        ovf_no = None
        vendor_name = row.vendor_name or ""
        vendor_gstin = None
        if order is not None:
            if (
                (order.source_module or "") == "crm"
                and (order.source_document_type or "") == "ovf"
            ):
                ovf_id = order.source_document_id
                ovf_no = getattr(order, "ovf_no", None)
            if not lite:
                try:
                    from modules.procurement.service.vendor_snapshot import vendor_print_fields

                    snap = vendor_print_fields(
                        ProcurementMasterDataAdapter(self._db).get_vendor(ctx, order.vendor_id)
                    )
                    vendor_name = vendor_name or (snap.get("vendor_name") or "")
                    vendor_gstin = snap.get("vendor_gstin")
                except Exception:
                    pass
        splits_payload: list[dict] = []
        if not lite:
            order_lines = self._db.scalars(
                select(ProcOrderLine).where(
                    ProcOrderLine.order_header_id == row.order_header_id,
                    ProcOrderLine.is_deleted.is_(False),
                )
            ).all()
            line_names = {
                ln.id: (ln.product_name or ln.product_code) for ln in order_lines
            }
            from modules.procurement.service.scm_fulfillment_service import ScmFulfillmentService

            fulfillment = ScmFulfillmentService(self._db)
            splits = fulfillment.list_doc_splits(
                order_header_id=row.order_header_id,
                receipt_batch_id=row.receipt_batch_id,
            )
            if not splits:
                splits = fulfillment.list_doc_splits(order_header_id=row.order_header_id)
            splits_payload = [
                fulfillment.serialize_doc_split(
                    split, product_name=line_names.get(split.order_line_id)
                )
                for split in splits
                if split_id is None or split.id == split_id
            ]
        source_documents = self.list_source_documents(ctx, row.order_header_id)
        return {
            "id": row.id,
            "task_code": row.task_code,
            "title": row.title,
            "status": row.status,
            "order_header_id": row.order_header_id,
            "receipt_batch_id": row.receipt_batch_id,
            "grn_number": row.grn_number or "",
            "purchase_order_number": row.purchase_order_number or "",
            "vendor_name": vendor_name,
            "customer_name": row.customer_name or "",
            "items_summary": row.items_summary or "",
            "assigned_user_id": row.assigned_user_id,
            "company_id": row.company_id,
            "branch_id": row.branch_id,
            "requested_by_id": requester_id,
            "requested_by_name": (names or {}).get(requester_id) if requester_id else None,
            "invoice_number": row.invoice_number,
            "invoice_date": row.invoice_date,
            "invoice_quantity": draft_qty,
            "invoice_amount": draft_amt,
            "suggested_quantity": suggested_qty,
            "suggested_amount": suggested_amount,
            "vendor_gstin": vendor_gstin,
            "ovf_id": ovf_id,
            "ovf_no": ovf_no,
            "grn_doc_split_id": split_id,
            "document_splits": splits_payload,
            "source_documents": source_documents,
            "completed_at": row.completed_at,
            "created_at": row.created_at,
        }

    def split_attachment(
        self,
        ctx: TenantContext,
        task_id: UUID,
        split_id: UUID,
        kind: str,
        index: int = 0,
    ) -> tuple[str, bytes]:
        import base64

        task = self.get_for_actor(ctx, task_id)
        split = self._db.get(ProcGrnDocSplit, split_id)
        if (
            split is None
            or getattr(split, "is_deleted", False)
            or split.order_header_id != task.order_header_id
        ):
            raise NotFoundException("Document split not found")
        if kind not in {"invoice", "dc", "billing"}:
            raise ConflictException("Document kind must be invoice, dc, or billing")
        key = kind
        refs = split.attachment_refs if isinstance(split.attachment_refs, dict) else {}
        from modules.procurement.service.scm_fulfillment_service import ScmFulfillmentService

        docs = ScmFulfillmentService._attachment_docs(refs.get(key))
        if index < 0 or index >= len(docs):
            raise NotFoundException("Attachment not found")
        doc = docs[index]
        b64 = str(doc.get("content_base64") or "").strip()
        name = str(doc.get("file_name") or "").strip() or f"{key}.bin"
        if not b64:
            raise NotFoundException("Attachment not found")
        try:
            raw = base64.b64decode(b64, validate=False)
        except Exception as exc:  # noqa: BLE001
            raise ConflictException("Attachment is not valid") from exc
        return name, raw

    def serialize_many(
        self,
        ctx: TenantContext,
        rows: list[ProcInvoiceGenerationTask],
        *,
        lite: bool = False,
    ) -> list[dict]:
        requester_ids: set[UUID] = set()
        for row in rows:
            rid = getattr(row, "requested_by", None) or getattr(row, "created_by", None)
            if rid is not None:
                requester_ids.add(rid)
        names = self._resolve_user_names(ctx.tenant_id, requester_ids)
        return [
            self.serialize(ctx, row, requester_names=names, lite=lite) for row in rows
        ]

    def _store_billing_split_docs(
        self,
        ctx: TenantContext,
        task: ProcInvoiceGenerationTask,
        splits: list,
    ) -> tuple[str | None, str | None, bytes | None, str | None, str]:
        import base64

        from modules.procurement.service.scm_fulfillment_service import ScmFulfillmentService

        fulfillment = ScmFulfillmentService(self._db)
        expected = fulfillment.list_doc_splits(
            order_header_id=task.order_header_id,
            receipt_batch_id=task.receipt_batch_id,
        )
        if not expected:
            expected = fulfillment.list_doc_splits(order_header_id=task.order_header_id)
        if not expected:
            raise ConflictException("No GRN quantity splits found for this invoice job")
        scoped = getattr(task, "grn_doc_split_id", None)
        if scoped is not None:
            expected = [row for row in expected if row.id == scoped]
            if not expected:
                raise ConflictException("Document split not found for this invoice job")
        by_id = {row.id: row for row in expected}
        seen: set[UUID] = set()
        numbers: list[str] = []
        first_name: str | None = None
        first_b64: str | None = None
        first_raw: bytes | None = None
        first_type: str | None = None
        for item in splits:
            sid = getattr(item, "split_id", None)
            inv_no = str(getattr(item, "invoice_number", "") or "").strip()
            files = list(getattr(item, "files", None) or [])
            if sid is None and isinstance(item, dict):
                sid = item.get("split_id")
                inv_no = str(item.get("invoice_number") or "").strip()
                files = list(item.get("files") or [])
            if sid not in by_id:
                raise ConflictException("Unknown document split on invoice job")
            if sid in seen:
                raise ConflictException("Duplicate split on invoice job")
            if not inv_no:
                raise ConflictException("Billing invoice number is required on each quantity split")
            seen.add(sid)
            docs: list[dict[str, str]] = []
            for file_row in files:
                if hasattr(file_row, "file_name"):
                    name = str(file_row.file_name or "").strip()
                    b64 = str(file_row.content_base64 or "").strip()
                    ctype = getattr(file_row, "content_type", None)
                else:
                    name = str(file_row.get("file_name") or "").strip()
                    b64 = str(file_row.get("content_base64") or "").strip()
                    ctype = file_row.get("content_type")
                if not name or not b64:
                    continue
                try:
                    raw = base64.b64decode(b64, validate=False)
                except Exception as exc:  # noqa: BLE001
                    raise ConflictException("Invoice document is not valid base64") from exc
                if not raw:
                    continue
                docs.append({"file_name": name[:255], "content_base64": b64})
                if first_name is None:
                    first_name = name[:255]
                    first_b64 = b64
                    first_raw = raw
                    first_type = str(ctype).strip() if ctype else None
            if not docs:
                raise ConflictException(
                    "Attach at least one billing invoice document on each quantity split"
                )
            row = by_id[sid]
            refs = dict(row.attachment_refs) if isinstance(row.attachment_refs, dict) else {}
            refs["billing"] = docs
            refs["billing_number"] = inv_no[:80]
            row.attachment_refs = refs
            row.updated_by = ctx.user_id
            if inv_no not in numbers:
                numbers.append(inv_no)
        missing = set(by_id) - seen
        if missing:
            raise ConflictException("Attach a billing invoice on every quantity split")
        return first_name, first_b64, first_raw, first_type, ", ".join(numbers)[:80]

    def submit(
        self,
        ctx: TenantContext,
        task_id: UUID,
        *,
        invoice_number: str,
        invoice_date: date,
        invoice_quantity: float | None = None,
        invoice_amount: float | None = None,
        file_name: str | None = None,
        content_base64: str | None = None,
        content_bytes: bytes | None = None,
        content_type: str | None = None,
        splits: list | None = None,
    ) -> ProcInvoiceGenerationTask:
        import base64

        task = self._repo.get(ctx, task_id)
        if task is None:
            raise NotFoundException("Invoice generation task not found")
        if task.status != "pending":
            raise ConflictException("Invoice generation task is already completed")
        if ctx.user_id is None:
            raise ForbiddenException("Authentication required")
        is_assignee = task.assigned_user_id == ctx.user_id
        if not is_assignee and not self._admin.is_admin(ctx):
            raise ForbiddenException("Only the assigned Accounts user can complete this task")

        first_file_name = (file_name or "").strip() or None
        first_encoded = (content_base64 or "").strip() or None
        first_raw = content_bytes
        first_type = content_type

        if splits:
            first_file_name, first_encoded, first_raw, first_type, number = (
                self._store_billing_split_docs(ctx, task, splits)
            )
        else:
            number = invoice_number.strip()
            if not number:
                raise ConflictException("Invoice number is required")
            raw = first_raw
            if raw is None and first_encoded:
                try:
                    raw = base64.b64decode(first_encoded, validate=False)
                except Exception as exc:  # noqa: BLE001
                    raise ConflictException("Invoice document is not valid base64") from exc
            if not first_file_name or not raw:
                raise ConflictException("Invoice document attachment is required")
            first_raw = raw

        if getattr(task, "grn_doc_split_id", None) is not None:
            qty = float(
                invoice_quantity
                if invoice_quantity is not None
                else (task.invoice_quantity or 0)
            )
            amount = float(
                invoice_amount
                if invoice_amount is not None
                else (task.invoice_amount or 0)
            )
        else:
            scm_qty, scm_amount = self.billing_totals_for_batch(
                ctx,
                order_id=task.order_header_id,
                receipt_batch_id=task.receipt_batch_id,
            )
            qty = scm_qty if scm_qty > 0 else float(invoice_quantity or 0)
            amount = scm_amount if scm_amount > 0 else float(invoice_amount or 0)
        if qty < 0:
            raise ConflictException("Invoice quantity cannot be negative")
        if amount < 0:
            raise ConflictException("Invoice amount cannot be negative")

        task.invoice_number = number[:80]
        task.invoice_date = invoice_date
        task.invoice_quantity = float(qty)
        task.invoice_amount = float(amount)
        task.status = "completed"
        task.completed_at = datetime.now(timezone.utc)
        task.completed_by = ctx.user_id
        task.updated_by = ctx.user_id

        # Mirror completed invoice onto the Billing GRN batch for Billing/challan prefill.
        from modules.procurement.service.scm_handoff_service import ScmHandoffService

        encoded = first_encoded
        raw = first_raw
        if not (encoded or "").strip() and raw:
            encoded = base64.b64encode(raw).decode("ascii")

        ScmHandoffService(self._db).update_receipt_batch_vendor_invoice(
            ctx,
            task.receipt_batch_id,
            vendor_invoice_number=number,
            vendor_invoice_date=invoice_date,
            vendor_invoice_quantity=float(qty),
            vendor_invoice_subtotal=float(amount),
            file_name=first_file_name,
            content_base64=encoded,
            content_type=first_type,
            branch_id=task.branch_id,
            company_id=task.company_id,
        )

        # Raise Accounts Receivable immediately — do not wait for Delivery Status.
        from modules.procurement.service.customer_delivery_service import CustomerDeliveryService

        CustomerDeliveryService(self._db).upsert_from_invoice(
            ctx,
            receipt_batch_id=task.receipt_batch_id,
            order_id=task.order_header_id,
            purchase_order_number=task.purchase_order_number or "",
            grn_summary=task.grn_number or "",
            customer_name=task.customer_name or "",
            quantity=float(qty) if qty else None,
            invoice_number=number,
            invoice_date=invoice_date,
            billed_amount=float(amount) if amount else None,
        )

        self._db.flush()
        return task
