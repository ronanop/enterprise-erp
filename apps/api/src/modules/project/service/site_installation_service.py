"""SiteInstallationService - workflow + WBS seeding for site delivery projects."""

from __future__ import annotations

import base64
import binascii
import logging
import re
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

from core.config import settings
from core.exceptions import (
    ConflictException,
    ForbiddenException,
    NotFoundException,
    ValidationException,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.master_data.published import EmployeeRead
from modules.project.domain.enums import (
    PrjEntityType,
    ProjectPhaseStatus,
    ProjectStatus,
    SiteDeliveryType,
    SiteInstallationStatus,
    SiteWorkflowStage,
    delivery_is_rack_only,
)
from modules.project.domain.exceptions import InvalidSiteInstallationState
from modules.project.models import PrjProject, PrjProjectTask
from modules.project.models.site_installation import PrjSiteInstallation
from modules.project.repository.project_milestone_repository import ProjectMilestoneRepository
from modules.project.repository.project_phase_repository import ProjectPhaseRepository
from modules.project.repository.project_repository import ProjectRepository
from modules.project.repository.project_task_repository import ProjectTaskRepository
from modules.project.repository.site_installation_repository import SiteInstallationRepository
from modules.project.service.document_number_service import DocumentNumberService
from modules.project.service.engines import ProjectEngine
from modules.project.service.engines import site_installation_engine as engine
from modules.project.service.engines.site_installation_template import wbs_for_delivery_type
from modules.project.service.notification_service import NotificationService
from modules.project.repository.project_notification_repository import (
    ProjectNotificationRepository,
)
from modules.project.service.project_assignment_scope import ProjectAssignmentScope
from modules.project.service.project_module_admin import ProjectModuleAdminService
from modules.project.service.project_scope_validator import ProjectScopeValidator
from shared.upload_safety import UnsafeUploadError, validate_upload

# Temporary SCM step owner for testing (swap later).
SCM_HEAD_EMAIL = "moksh@cachedigitech.com"
SCM_HEAD_EMPLOYEE_ID = UUID("48e464b4-36b9-4bfe-945b-683cda39bed2")

_STAGE_ATTACHMENT_FIELDS = frozenset(engine.STAGE_ATTACHMENT_FIELDS.values())
_SAFE_FIELD_RE = re.compile(r"^[a-z0-9_]+$")


class SiteInstallationService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = SiteInstallationRepository(db)
        self._projects = ProjectRepository(db)
        self._phases = ProjectPhaseRepository(db)
        self._milestones = ProjectMilestoneRepository(db)
        self._tasks = ProjectTaskRepository(db)
        self._scope = ProjectScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._audit = PlatformAuditFacade(db)
        self._assignment = ProjectAssignmentScope(db)
        self._module_admin = ProjectModuleAdminService(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        rows = self._repo.list_rows(ctx, cid)
        return self._assignment.filter_site_installations(ctx, rows)

    def get(self, ctx: TenantContext, row_id: UUID) -> PrjSiteInstallation:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Site installation not found")
        self._assignment.ensure_project_access(ctx, row.project_id, row.company_id)
        return self._heal_incomplete_qty_stages(ctx, row)

    def get_by_project(self, ctx: TenantContext, project_id: UUID) -> PrjSiteInstallation:
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        self._assignment.ensure_project_access(ctx, project_id, project.company_id)
        row = self._repo.get_by_project(ctx, project_id)
        if row is None:
            raise NotFoundException("Site installation not found for project")
        return self._heal_incomplete_qty_stages(ctx, row)

    def get_or_bootstrap(
        self, ctx: TenantContext, project_id: UUID, **fields
    ) -> PrjSiteInstallation:
        """Return existing workflow or create + seed WBS for the project."""
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        self._assignment.ensure_project_access(ctx, project_id, project.company_id)
        existing = self._repo.get_by_project(ctx, project_id)
        if existing is not None:
            return self._heal_incomplete_qty_stages(
                ctx, self._ensure_cloud_po_lines(ctx, existing)
            )
        self._module_admin.ensure_admin(ctx)
        return self._create_for_project(ctx, project, **fields)

    def _heal_incomplete_qty_stages(
        self, ctx: TenantContext, row: PrjSiteInstallation
    ) -> PrjSiteInstallation:
        """Re-open SCM / Onsite Delivery when remaining qty > 0 (Partial-style)."""
        updates = engine.incomplete_qty_stage_heal_updates(row)
        if not updates:
            return row
        updated = self._repo.update(ctx, row.id, **updates)
        return updated if updated is not None else row

    def _ensure_cloud_po_lines(
        self, ctx: TenantContext, row: PrjSiteInstallation
    ) -> PrjSiteInstallation:
        """Backfill / refresh cloud PO snapshot from queue handoffs when incomplete."""
        existing_lines = list(getattr(row, "cloud_po_lines", None) or [])
        needs_qty = bool(existing_lines) and any(
            not isinstance(line, dict)
            or line.get("quantity") in (None, "", 0, "0")
            for line in existing_lines
        )
        if existing_lines and not needs_qty:
            return row
        cloud = (row.cloud_name or "").strip()
        if not cloud:
            return row
        from modules.project.repository.po_queue_handoff_repository import (
            PoQueueHandoffRepository,
        )

        siblings = PoQueueHandoffRepository(self._db).list_by_cloud_name(
            ctx, row.company_id, cloud, include_deleted=True
        )
        if not siblings:
            return row

        def _line_qty(sibling: object) -> int | None:
            try:
                rack = int(str(getattr(sibling, "rack_quantity", None) or "0").strip() or "0")
            except ValueError:
                rack = 0
            try:
                server = int(
                    str(getattr(sibling, "server_quantity", None) or "0").strip() or "0"
                )
            except ValueError:
                server = 0
            total = max(0, rack) + max(0, server)
            return total if total > 0 else None

        def _line_key(project: str, circle: str, site: str, line_type: str, po: str) -> tuple:
            return (
                (project or "").casefold(),
                (circle or "").casefold(),
                (site or "").casefold(),
                (line_type or "").casefold(),
                (po or "").casefold(),
            )

        sibling_qty: dict[tuple, int] = {}
        for sibling in siblings:
            key = _line_key(
                sibling.project_name or "",
                sibling.circle_name or "",
                sibling.site_name or "",
                (getattr(sibling, "line_type", None) or sibling.server_type or ""),
                sibling.customer_po_number or "",
            )
            qty = _line_qty(sibling) or 0
            sibling_qty[key] = sibling_qty.get(key, 0) + qty

        if existing_lines and needs_qty:
            refreshed: list[dict] = []
            changed = False
            for line in existing_lines:
                if not isinstance(line, dict):
                    refreshed.append(line)  # type: ignore[arg-type]
                    continue
                next_line = dict(line)
                if next_line.get("quantity") in (None, "", 0, "0"):
                    key = _line_key(
                        str(next_line.get("project_name") or ""),
                        str(next_line.get("circle_name") or ""),
                        str(next_line.get("site_name") or ""),
                        str(next_line.get("line_type") or ""),
                        str(next_line.get("customer_po_number") or ""),
                    )
                    qty = sibling_qty.get(key) or 0
                    if qty > 0:
                        next_line["quantity"] = qty
                        changed = True
                refreshed.append(next_line)
            if not changed:
                return row
            updated = self._repo.update(ctx, row.id, cloud_po_lines=refreshed)
            return updated or row

        snapshot = [
            {
                "project_name": (sibling.project_name or "").strip() or None,
                "circle_name": (sibling.circle_name or "").strip() or None,
                "site_name": (sibling.site_name or "").strip() or None,
                "line_type": (
                    (getattr(sibling, "line_type", None) or sibling.server_type or "")
                    .strip()
                    or None
                ),
                "quantity": _line_qty(sibling),
                "customer_po_number": (sibling.customer_po_number or "").strip() or None,
                "document_date": (
                    sibling.document_date.isoformat() if sibling.document_date else None
                ),
            }
            for sibling in siblings
        ]
        updated = self._repo.update(ctx, row.id, cloud_po_lines=snapshot)
        return updated or row

    def create_for_project(
        self, ctx: TenantContext, project_id: UUID, **fields
    ) -> PrjSiteInstallation:
        self._module_admin.ensure_admin(ctx)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        if self._repo.get_by_project(ctx, project_id) is not None:
            raise ConflictException("Site installation already exists for this project")
        return self._create_for_project(ctx, project, **fields)

    def ensure_for_new_project(
        self, ctx: TenantContext, project: PrjProject, **fields
    ) -> PrjSiteInstallation:
        """Called from ProjectService.create to attach the site workflow.

        When Intake fields from create satisfy gates, auto-advance to Assignment
        so the UI can open Step 2 (assign stage owners) immediately.
        """
        row = self._create_for_project(ctx, project, **fields)
        try:
            engine.assert_advance_gates(row, "complete_intake")
            new_stage = engine.transition(
                row.workflow_stage, "complete_intake", row.delivery_type
            )
            updated = self._repo.update(ctx, row.id, workflow_stage=new_stage)
            if updated is not None:
                self._sync_phase_status(ctx, project.id, new_stage)
                return updated
        except InvalidSiteInstallationState:
            pass
        return row

    def _create_for_project(
        self, ctx: TenantContext, project: PrjProject, **fields
    ) -> PrjSiteInstallation:
        delivery = fields.pop("delivery_type", SiteDeliveryType.SERVER_OS_RACK.value)
        if delivery not in {e.value for e in SiteDeliveryType}:
            raise InvalidSiteInstallationState(f"Invalid delivery_type '{delivery}'")

        doc = self._numbers.generate(
            PrjEntityType.SITE_INSTALLATION,
            project.company_id,
            PrjSiteInstallation,
            "document_number",
        )
        row = self._repo.create(
            ctx,
            company_id=project.company_id,
            branch_id=project.branch_id,
            project_id=project.id,
            document_number=doc,
            delivery_type=delivery,
            workflow_stage=SiteWorkflowStage.INTAKE.value,
            status=SiteInstallationStatus.ACTIVE.value,
            # Survey is the first delivery step - starts on project creation day
            survey_assigned_date=date.today(),
            **fields,
        )
        self._seed_wbs(ctx, project, delivery)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def _seed_wbs(self, ctx: TenantContext, project: PrjProject, delivery_type: str) -> None:
        existing_phases = [
            p
            for p in self._phases.list_rows(ctx, project.company_id)
            if p.project_id == project.id and p.phase_code.startswith("PH-")
        ]
        if existing_phases:
            return

        start = project.planned_start_date
        end = project.planned_end_date
        span_days = max((end - start).days, 1)
        phases = wbs_for_delivery_type(delivery_type)
        n = len(phases) or 1

        for idx, spec in enumerate(phases):
            phase_start = start + timedelta(days=int(span_days * idx / n))
            phase_end = start + timedelta(days=int(span_days * (idx + 1) / n))
            if phase_end < phase_start:
                phase_end = phase_start
            if phase_end > end:
                phase_end = end

            phase = self._phases.create(
                ctx,
                company_id=project.company_id,
                branch_id=project.branch_id,
                project_id=project.id,
                phase_code=spec.code,
                phase_name=spec.name,
                sequence_no=spec.sequence_no,
                planned_start_date=phase_start,
                planned_end_date=phase_end,
                status=(
                    ProjectPhaseStatus.ACTIVE.value
                    if idx == 0
                    else ProjectPhaseStatus.PLANNED.value
                ),
            )
            milestone = self._milestones.create(
                ctx,
                company_id=project.company_id,
                branch_id=project.branch_id,
                project_id=project.id,
                phase_id=phase.id,
                milestone_code=spec.milestone.code,
                milestone_name=spec.milestone.name,
                due_date=phase_end,
                status="planned",
            )
            for task_spec in spec.milestone.tasks:
                doc = self._numbers.generate(
                    PrjEntityType.PROJECT_TASK,
                    project.company_id,
                    PrjProjectTask,
                    "document_number",
                )
                self._tasks.create(
                    ctx,
                    company_id=project.company_id,
                    branch_id=project.branch_id,
                    project_id=project.id,
                    phase_id=phase.id,
                    milestone_id=milestone.id,
                    document_number=doc,
                    task_name=task_spec.task_name,
                    priority=task_spec.priority,
                    planned_start_date=phase_start,
                    due_date=phase_end,
                    status="open",
                )

    def _ensure_current_stage_editor(
        self, ctx: TenantContext, site: PrjSiteInstallation, project: PrjProject
    ) -> None:
        # Module admin may update any stage (stepwise assignee assignment from Project Tracking).
        if self._module_admin.is_admin(ctx):
            return

        employee_id = self._assignment.resolve_employee_id(ctx)
        if employee_id is None:
            raise ForbiddenException("Employee profile required to edit site workflow")

        stage = site.workflow_stage
        if stage in {
            SiteWorkflowStage.INTAKE.value,
            SiteWorkflowStage.ASSIGNMENT.value,
        }:
            raise ForbiddenException(
                "Only the Project Management module admin can edit Intake / Assignment"
            )

        owned_stages = [
            stage_key
            for stage_key, field in engine.STAGE_ASSIGNEE_FIELDS.items()
            if getattr(site, field, None) == employee_id
        ]
        if not owned_stages:
            raise ForbiddenException("Only the assigned stage owner can update this workflow step")

        lookup_stage = stage
        if lookup_stage == SiteWorkflowStage.CONFIGURATION.value:
            lookup_stage = SiteWorkflowStage.INSTALLATION.value

        if lookup_stage in owned_stages:
            return

        for owned in owned_stages:
            if engine.is_stage_unlocked_by_progress(site, owned):
                return

        raise ForbiddenException("Only the assigned stage owner can update this workflow step")

    def _ensure_can_run_advance_action(
        self, ctx: TenantContext, site: PrjSiteInstallation, project: PrjProject, action: str
    ) -> None:
        employee_id = self._assignment.resolve_employee_id(ctx)
        if employee_id is None:
            raise ForbiddenException("Employee profile required to advance site workflow")

        if action in {"complete_intake", "complete_assignment"}:
            self._module_admin.ensure_admin(ctx)
            return

        if self._module_admin.is_admin(ctx):
            return

        action_stage: dict[str, str] = {
            "complete_survey": SiteWorkflowStage.SURVEY.value,
            "complete_scm": SiteWorkflowStage.SCM.value,
            "complete_iut": SiteWorkflowStage.IUT.value,
            "complete_onsite_delivery": SiteWorkflowStage.ONSITE_DELIVERY.value,
            "complete_material_handover": SiteWorkflowStage.MATERIAL_HANDOVER.value,
            "complete_onsite": SiteWorkflowStage.ONSITE.value,
            "complete_installation": SiteWorkflowStage.INSTALLATION.value,
            "complete_installation_rack_only": SiteWorkflowStage.INSTALLATION.value,
            "complete_acceptance": SiteWorkflowStage.ACCEPTANCE.value,
        }
        required_stage = action_stage.get(action)
        if required_stage is None:
            return

        # Module admins may complete Onsite Delivery (auto-owned by PM + admins).
        if (
            required_stage == SiteWorkflowStage.ONSITE_DELIVERY.value
            and self._module_admin.is_admin(ctx)
        ):
            return

        lookup_stage = required_stage
        field = engine.STAGE_ASSIGNEE_FIELDS.get(lookup_stage)
        if not field:
            raise ForbiddenException("Invalid workflow action")
        assignee_id = getattr(site, field, None)
        if assignee_id is None and lookup_stage == SiteWorkflowStage.ONSITE_DELIVERY.value:
            assignee_id = getattr(site, "onsite_assignee_employee_id", None)
        if assignee_id != employee_id:
            raise ForbiddenException("Only the assigned stage owner can complete this step")

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> PrjSiteInstallation:
        row = self.get(ctx, row_id)
        project = self._projects.get(ctx, row.project_id)
        if project is None:
            raise NotFoundException("Project not found")
        self._ensure_current_stage_editor(ctx, row, project)
        if row.status == SiteInstallationStatus.COMPLETED.value:
            raise InvalidSiteInstallationState("Completed site installation cannot be edited")
        if row.status == SiteInstallationStatus.CANCELLED.value:
            raise InvalidSiteInstallationState("Cancelled site installation cannot be edited")
        if "workflow_stage" in fields or "status" in fields:
            raise InvalidSiteInstallationState("Use advance actions to change workflow stage")
        if "delivery_type" in fields and fields["delivery_type"] != row.delivery_type:
            if row.workflow_stage != SiteWorkflowStage.INTAKE.value:
                raise InvalidSiteInstallationState(
                    "Delivery type can only change during Intake"
                )
        self._guard_skipped_stage_progress(row, fields)
        self._preserve_received_material_rows(row, fields)
        self._apply_material_line_side_effects(fields)
        self._merge_iut_stamps_from_existing(row, fields)
        iut_transfers = self._maybe_apply_iut_transfers(ctx, project, row, fields)
        self._reject_completed_progress_with_remaining_qty(row, fields)
        self._stamp_assignee_dates(row, fields)
        self._stamp_progress_finished_dates(row, fields)
        self._stamp_checkpoint_yes_at(row, fields)
        # Snapshot before mutate for No-answer detection
        stage_key = self._infer_saved_stage(row, fields)
        # Repo update mutates the same ORM instance (identity map). Capture prior
        # values first or assignee/progress "before" checks always see the new state
        # and skip assignment / completion emails.
        prior = self._snapshot_site_for_alerts(row)
        updated = self._repo.update(ctx, row_id, **fields)
        if updated is None:
            raise NotFoundException("Site installation not found")
        setattr(updated, "iut_transfers_applied", iut_transfers or None)
        # Isolate each alert so one SMTP/savepoint failure cannot skip the rest
        # (assignment mail was previously dropped when a sibling notify failed).
        self._run_isolated_alert(
            "stage_completion",
            lambda: self._notify_stage_completion(
                ctx, project, prior, updated, fields, stage_key
            ),
        )
        self._run_isolated_alert(
            "stage_saved",
            lambda: self._notify_admins_stage_saved(
                ctx, project, prior, updated, fields, stage_key
            ),
        )
        self._run_isolated_alert(
            "stage_assigned",
            lambda: self._notify_assignees_on_assign(
                ctx, project, prior, updated, fields
            ),
        )
        return updated

    @staticmethod
    def _snapshot_site_for_alerts(row: PrjSiteInstallation) -> SimpleNamespace:
        """Copy alert-relevant columns before in-place ORM update."""
        keys: set[str] = set(engine.STAGE_ASSIGNEE_FIELDS.values())
        keys.update(engine.STAGE_PROGRESS_FIELDS.values())
        keys.add("onsite_progress_status")
        for checklist in engine.STAGE_CHECKLIST_NO_FIELDS.values():
            keys.update(name for name, _ in checklist)
        return SimpleNamespace(**{key: getattr(row, key, None) for key in keys})

    def _run_isolated_alert(self, label: str, fn: Callable[[], None]) -> None:
        """Run one notification fan-out inside its own savepoint; never roll back the save."""
        try:
            with self._db.begin_nested():
                fn()
        except Exception:  # noqa: BLE001 - alerts must not roll back the save
            logger.exception("Site installation alert failed (%s)", label)

    @staticmethod
    def _normalize_lines(raw: object) -> list[dict]:
        if not isinstance(raw, list):
            return []
        out: list[dict] = []
        for item in raw:
            if hasattr(item, "model_dump"):
                item = item.model_dump()
            if not isinstance(item, dict):
                continue
            typ = str(item.get("type") or "").strip()
            try:
                qty = int(item.get("quantity"))
            except (TypeError, ValueError):
                continue
            if typ and qty > 0:
                line_date = item.get("date")
                if hasattr(line_date, "isoformat"):
                    line_date = line_date.isoformat()
                elif line_date is not None:
                    line_date = str(line_date).strip() or None
                line: dict = {"type": typ, "quantity": qty, "date": line_date}
                site_name = str(item.get("site_name") or "").strip() or None
                if site_name:
                    line["site_name"] = site_name
                iut_done = item.get("iut_done")
                if iut_done is True or str(iut_done).strip().lower() in {
                    "1",
                    "true",
                    "yes",
                }:
                    line["iut_done"] = True
                elif iut_done is False or str(iut_done).strip().lower() in {
                    "0",
                    "false",
                    "no",
                }:
                    line["iut_done"] = False
                else:
                    line["iut_done"] = None
                for key in (
                    "iut_yes_at",
                    "iut_new_site_name",
                    "iut_original_site_name",
                    "iut_received_from_project_id",
                    "iut_received_from_site",
                    "iut_transfer_ref",
                ):
                    raw_val = item.get(key)
                    if raw_val is None:
                        line[key] = None
                    else:
                        text = str(raw_val).strip()
                        line[key] = text or None
                try:
                    iut_qty = int(item.get("iut_quantity"))
                    line["iut_quantity"] = iut_qty if iut_qty >= 0 else None
                except (TypeError, ValueError):
                    line["iut_quantity"] = None
                try:
                    transferred = int(item.get("iut_transferred_quantity"))
                    line["iut_transferred_quantity"] = (
                        transferred if transferred >= 0 else None
                    )
                except (TypeError, ValueError):
                    line["iut_transferred_quantity"] = None
                waves = engine.iut_waves_for_line(
                    {**line, "iut_waves": item.get("iut_waves")}
                )
                if waves:
                    engine.sync_iut_totals_from_waves(line, waves, material=True)
                else:
                    line["iut_waves"] = None
                out.append(line)
        return out

    @staticmethod
    def _json_safe_value(value: object) -> object:
        if hasattr(value, "isoformat"):
            return value.isoformat()
        return value

    @staticmethod
    def _line_qty_int(value: object) -> int:
        try:
            n = int(str(value).strip() or "0")
        except (TypeError, ValueError):
            return 0
        return max(0, n)

    @classmethod
    def _normalize_delivery_waves(
        cls, raw_waves: object, *, delivered: int, onsite: int, installed: int
    ) -> list[dict]:
        """Normalize wave rows; synthesize wave 1 from aggregates when missing."""
        waves: list[dict] = []
        if isinstance(raw_waves, list):
            for index, item in enumerate(raw_waves):
                if hasattr(item, "model_dump"):
                    item = item.model_dump(mode="json")
                if not isinstance(item, dict):
                    continue
                scm_qty = cls._line_qty_int(item.get("scm_quantity"))
                onsite_iut_qty = min(
                    cls._line_qty_int(item.get("onsite_iut_quantity")), scm_qty
                )
                onsite_qty = min(
                    cls._line_qty_int(item.get("onsite_quantity")),
                    max(0, scm_qty - onsite_iut_qty),
                )
                installed_iut_qty = min(
                    cls._line_qty_int(item.get("installed_iut_quantity")),
                    onsite_iut_qty,
                )
                installed_qty = min(
                    cls._line_qty_int(item.get("installed_quantity")), onsite_qty
                )
                if (
                    scm_qty <= 0
                    and onsite_qty <= 0
                    and onsite_iut_qty <= 0
                    and installed_qty <= 0
                    and installed_iut_qty <= 0
                ):
                    continue
                mo_raw = item.get("mo_request")
                mo_request = (
                    True
                    if mo_raw is True or str(mo_raw).strip().lower() in {"1", "true", "yes"}
                    else False
                    if mo_raw is False
                    or str(mo_raw).strip().lower() in {"0", "false", "no"}
                    else None
                )
                waves.append(
                    {
                        "wave_no": index + 1,
                        "scm_quantity": scm_qty,
                        "delivery_date": cls._json_safe_value(
                            item.get("delivery_date")
                        ),
                        "onsite_quantity": onsite_qty,
                        "onsite_iut_quantity": onsite_iut_qty,
                        "onsite_delivery_date": cls._json_safe_value(
                            item.get("onsite_delivery_date")
                        ),
                        "installed_quantity": installed_qty,
                        "installed_iut_quantity": installed_iut_qty,
                        "installed_date": cls._json_safe_value(
                            item.get("installed_date")
                        ),
                        "mo_request": mo_request,
                        "mo_request_date": cls._json_safe_value(
                            item.get("mo_request_date")
                        ),
                    }
                )
        if not waves and (delivered > 0 or onsite > 0 or installed > 0):
            scm_qty = max(delivered, onsite, installed)
            onsite_qty = min(max(onsite, installed), scm_qty)
            installed_qty = min(installed, onsite_qty)
            waves.append(
                {
                    "wave_no": 1,
                    "scm_quantity": scm_qty,
                    "delivery_date": None,
                    "onsite_quantity": onsite_qty,
                    "onsite_iut_quantity": 0,
                    "onsite_delivery_date": None,
                    "installed_quantity": installed_qty,
                    "installed_iut_quantity": 0,
                    "installed_date": None,
                    "mo_request": None,
                    "mo_request_date": None,
                }
            )
        return waves

    @classmethod
    def _normalize_cloud_po_lines(cls, raw: object) -> list[dict]:
        """Coerce CloudPoLine models/dates into JSONB-safe dicts; sync wave aggregates."""
        if not isinstance(raw, list):
            return []
        out: list[dict] = []
        for item in raw:
            if hasattr(item, "model_dump"):
                item = item.model_dump(mode="json")
            if not isinstance(item, dict):
                continue
            line = {
                key: cls._json_safe_value(value)
                for key, value in item.items()
            }
            quantity = cls._line_qty_int(line.get("quantity"))
            delivered = cls._line_qty_int(line.get("delivered_quantity"))
            onsite = cls._line_qty_int(line.get("onsite_delivered_quantity"))
            installed = cls._line_qty_int(line.get("installed_quantity"))
            if quantity > 0:
                delivered = min(delivered, quantity)
            waves = cls._normalize_delivery_waves(
                line.get("delivery_waves"),
                delivered=delivered,
                onsite=onsite,
                installed=installed,
            )
            if waves:
                delivered = sum(int(w["scm_quantity"]) for w in waves)
                onsite = sum(
                    int(w["onsite_quantity"]) + int(w.get("onsite_iut_quantity") or 0)
                    for w in waves
                )
                installed = sum(
                    int(w["installed_quantity"])
                    + int(w.get("installed_iut_quantity") or 0)
                    for w in waves
                )
                if quantity > 0:
                    delivered = min(delivered, quantity)
                onsite = min(onsite, delivered)
                installed = min(installed, onsite)
                line["delivery_waves"] = waves
                line["delivery_date"] = (
                    waves[-1].get("delivery_date")
                    if delivered > 0
                    else None
                )
                line["onsite_delivery_date"] = (
                    next(
                        (
                            w.get("onsite_delivery_date")
                            for w in reversed(waves)
                            if w.get("onsite_delivery_date")
                        ),
                        None,
                    )
                    if onsite > 0
                    else None
                )
                line["installed_date"] = (
                    next(
                        (
                            w.get("installed_date")
                            for w in reversed(waves)
                            if w.get("installed_date")
                        ),
                        None,
                    )
                    if installed > 0
                    else None
                )
            else:
                line.pop("delivery_waves", None)
            line["delivered_quantity"] = delivered
            line["onsite_delivered_quantity"] = onsite
            line["installed_quantity"] = installed
            out.append(line)
        return out

    def _apply_material_line_side_effects(self, fields: dict) -> None:
        if "cable_lines" in fields:
            lines = self._normalize_lines(fields["cable_lines"])
            fields["cable_lines"] = lines
            fields["cable_length"] = (
                "; ".join(f"{line['type']} × {line['quantity']}" for line in lines)
                if lines
                else None
            )
        if "lug_lines" in fields:
            lines = self._normalize_lines(fields["lug_lines"])
            fields["lug_lines"] = lines
            fields["lugs"] = bool(lines)
        if "industrial_socket_lines" in fields:
            lines = self._normalize_lines(fields["industrial_socket_lines"])
            fields["industrial_socket_lines"] = lines
            fields["industrial_socket"] = bool(lines)
        if "cloud_po_lines" in fields:
            fields["cloud_po_lines"] = self._normalize_cloud_po_lines(
                fields["cloud_po_lines"]
            )

    @staticmethod
    def _iut_po_fingerprint(line: dict) -> tuple[str, str]:
        return (
            str(line.get("line_type") or "").strip().casefold(),
            str(line.get("customer_po_number") or "").strip().casefold(),
        )

    @staticmethod
    def _merge_iut_stamps_from_existing(
        row: PrjSiteInstallation, fields: dict
    ) -> None:
        """Keep server-side transfer stamps when the client omits them."""
        stamp_keys = (
            "iut_transferred_quantity",
            "iut_transfer_dest_project_id",
            "iut_received_from_project_id",
            "iut_received_from_site",
        )

        def merge_locked_waves(next_line: dict, match: dict, *, material: bool) -> None:
            """Transferred waves cannot be dropped, reduced or re-pointed by the client."""
            if not engine._iut_done_is_yes(next_line.get("iut_done")):
                return
            locked = [
                w for w in engine.iut_waves_for_line(match) if w["transferred_quantity"] > 0
            ]
            if not locked:
                return
            waves = engine.iut_waves_for_line(next_line)
            by_no = {w["wave_no"]: w for w in waves}
            for old in locked:
                current = by_no.get(old["wave_no"])
                if current is None:
                    waves.insert(min(old["wave_no"] - 1, len(waves)), dict(old))
                    continue
                current["transferred_quantity"] = max(
                    current["transferred_quantity"], old["transferred_quantity"]
                )
                current["quantity"] = max(
                    current["quantity"], current["transferred_quantity"]
                )
                current["dest_site_name"] = old["dest_site_name"]
                current["dest_project_id"] = old.get("dest_project_id")
                current["transfer_date"] = (
                    old["transfer_date"] or current["transfer_date"]
                )
            for index, wave in enumerate(waves, start=1):
                wave["wave_no"] = index
            engine.sync_iut_totals_from_waves(next_line, waves, material=material)

        def merge_list(
            incoming: object, existing: object, *, material: bool = False
        ) -> list:
            if not isinstance(incoming, list):
                return list(incoming or []) if isinstance(incoming, list) else []
            prior = existing if isinstance(existing, list) else []
            if material:
                ref = lambda item: str(item.get("iut_transfer_ref") or "").strip()  # noqa: E731
                prior_by_ref = {
                    ref(item): item
                    for item in prior
                    if isinstance(item, dict) and ref(item)
                }
                prior = [
                    item for item in prior if not (isinstance(item, dict) and ref(item))
                ]
            out: list = []
            plain_index = -1
            for line in incoming:
                if not isinstance(line, dict):
                    out.append(line)
                    continue
                next_line = dict(line)
                if material and ref(next_line):
                    match = prior_by_ref.get(ref(next_line))
                    if isinstance(match, dict):
                        for key in ("iut_transferred_quantity",):
                            if next_line.get(key) is None and match.get(key) is not None:
                                next_line[key] = match.get(key)
                        merge_locked_waves(next_line, match, material=True)
                    out.append(next_line)
                    continue
                plain_index += 1
                index = plain_index
                match = prior[index] if index < len(prior) and isinstance(prior[index], dict) else None
                if match is None:
                    fp = (
                        str(next_line.get("line_type") or next_line.get("type") or "")
                        .strip()
                        .casefold(),
                        str(next_line.get("customer_po_number") or "").strip().casefold(),
                    )
                    for candidate in prior:
                        if not isinstance(candidate, dict):
                            continue
                        cfp = (
                            str(
                                candidate.get("line_type") or candidate.get("type") or ""
                            )
                            .strip()
                            .casefold(),
                            str(candidate.get("customer_po_number") or "")
                            .strip()
                            .casefold(),
                        )
                        if cfp == fp and fp[0]:
                            match = candidate
                            break
                if isinstance(match, dict):
                    for key in stamp_keys:
                        if next_line.get(key) is None and match.get(key) is not None:
                            next_line[key] = match.get(key)
                    merge_locked_waves(next_line, match, material=material)
                out.append(next_line)
            return out

        if "cloud_po_lines" in fields:
            fields["cloud_po_lines"] = merge_list(
                fields["cloud_po_lines"], getattr(row, "cloud_po_lines", None)
            )
        for attr in ("cable_lines", "industrial_socket_lines", "lug_lines"):
            if attr in fields:
                fields[attr] = merge_list(
                    fields[attr], getattr(row, attr, None), material=True
                )

    _MATERIAL_LINE_ATTRS = ("cable_lines", "industrial_socket_lines", "lug_lines")

    def _apply_iut_material_transfers(
        self,
        ctx: TenantContext,
        project: PrjProject,
        source_row: PrjSiteInstallation,
        material_by_attr: dict[str, list],
    ) -> tuple[dict[str, list], list[dict]]:
        """Push untransferred material wave qty into the dest project's Survey lines.

        Each wave delta becomes its own new row on the destination (never merged
        into an existing row), tagged with where it came from.
        """
        applied: list[dict] = []
        dest_cache: dict[str, tuple[PrjProject, PrjSiteInstallation, dict[str, list]]] = {}
        out_by_attr: dict[str, list] = {}
        today = date.today().isoformat()

        for attr, lines in material_by_attr.items():
            out: list = []
            for line in lines:
                if not isinstance(line, dict):
                    out.append(line)
                    continue
                next_line = dict(line)
                line_label = str(next_line.get("type") or "Material")
                if not engine._iut_done_is_yes(next_line.get("iut_done")):
                    if engine._iut_done_is_no(next_line.get("iut_done")) and (
                        self._line_qty_int(next_line.get("iut_transferred_quantity")) > 0
                    ):
                        raise ValidationException(
                            "Cannot mark IUT No after quantity was already transferred "
                            f"for material line '{line_label}'."
                        )
                    out.append(next_line)
                    continue

                waves = engine.cap_iut_waves(
                    engine.iut_waves_for_line(next_line),
                    engine._material_iut_cap_qty(next_line),
                )
                source_site = (
                    str(
                        source_row.site_name
                        or next_line.get("iut_original_site_name")
                        or next_line.get("site_name")
                        or project.project_name
                        or ""
                    ).strip()
                    or None
                )
                for wave in waves:
                    dest_name = wave["dest_site_name"]
                    wanted = wave["quantity"]
                    already = wave["transferred_quantity"]
                    delta = wanted - already
                    if not dest_name or delta <= 0:
                        continue

                    dest_project = self._resolve_iut_dest_project(ctx, project, dest_name)
                    stamped_dest = str(wave.get("dest_project_id") or "").strip()
                    if stamped_dest and stamped_dest != str(dest_project.id) and already > 0:
                        raise ValidationException(
                            f"IUT wave {wave['wave_no']} of material line '{line_label}' "
                            "was already transferred to a different project. Add a new "
                            "wave to send the remaining qty to another site."
                        )

                    cache_key = str(dest_project.id)
                    if cache_key not in dest_cache:
                        dest_site = self._repo.get_by_project(ctx, dest_project.id)
                        if dest_site is None:
                            raise ValidationException(
                                f"Destination project '{dest_project.project_name}' has no "
                                "site installation record yet."
                            )
                        dest_cache[cache_key] = (dest_project, dest_site, {})
                    _, dest_site, dest_lists = dest_cache[cache_key]
                    if attr not in dest_lists:
                        existing = getattr(dest_site, attr, None)
                        dest_lists[attr] = list(existing) if isinstance(existing, list) else []
                    dest_lists[attr].append(
                        {
                            "type": next_line.get("type"),
                            "quantity": delta,
                            "date": today,
                            "site_name": str(
                                dest_site.site_name or dest_project.project_name or ""
                            ).strip()
                            or None,
                            "iut_done": None,
                            "iut_received_from_project_id": str(project.id),
                            "iut_received_from_site": source_site,
                            "iut_transfer_ref": uuid4().hex,
                        }
                    )

                    wave["transferred_quantity"] = wanted
                    wave["dest_project_id"] = str(dest_project.id)
                    wave["transfer_date"] = wave["transfer_date"] or today
                    applied.append(
                        {
                            "kind": attr,
                            "line_label": f"{line_label} (wave {wave['wave_no']})",
                            "quantity": delta,
                            "dest_project_id": str(dest_project.id),
                            "dest_project_name": str(dest_project.project_name or dest_name),
                        }
                    )
                engine.sync_iut_totals_from_waves(next_line, waves, material=True)
                out.append(next_line)
            out_by_attr[attr] = out

        for _dest_project, dest_site, dest_lists in dest_cache.values():
            if not dest_lists:
                continue
            dest_fields: dict = dict(dest_lists)
            self._apply_material_line_side_effects(dest_fields)
            self._repo.update(ctx, dest_site.id, **dest_fields)

        return out_by_attr, applied

    @classmethod
    def _preserve_received_material_rows(
        cls, row: PrjSiteInstallation, fields: dict
    ) -> None:
        """Rows received via IUT stay on the destination with their type and qty locked."""
        for attr in cls._MATERIAL_LINE_ATTRS:
            if attr not in fields:
                continue
            existing = getattr(row, attr, None)
            received: dict[str, dict] = {}
            if isinstance(existing, list):
                for line in existing:
                    if isinstance(line, dict) and str(line.get("iut_transfer_ref") or "").strip():
                        received[str(line["iut_transfer_ref"]).strip()] = line
            incoming = cls._normalize_lines(fields[attr])
            out: list = []
            seen: set[str] = set()
            for line in incoming:
                if not isinstance(line, dict):
                    out.append(line)
                    continue
                next_line = dict(line)
                ref = str(next_line.get("iut_transfer_ref") or "").strip()
                original = received.get(ref) if ref else None
                if original is None:
                    for key in (
                        "iut_transfer_ref",
                        "iut_received_from_project_id",
                        "iut_received_from_site",
                    ):
                        next_line[key] = None
                else:
                    seen.add(ref)
                    for key in (
                        "type",
                        "quantity",
                        "date",
                        "iut_received_from_project_id",
                        "iut_received_from_site",
                    ):
                        next_line[key] = original.get(key)
                out.append(next_line)
            for ref, original in received.items():
                if ref not in seen:
                    out.append(dict(original))
            fields[attr] = out

    @classmethod
    def _build_dest_po_line_from_transfer(
        cls,
        source_line: dict,
        *,
        delta: int,
        source_project: PrjProject,
        source_row: PrjSiteInstallation,
        dest_project: PrjProject,
        dest_row: PrjSiteInstallation,
    ) -> dict:
        today = date.today().isoformat()
        delivery_date = source_line.get("delivery_date") or today
        dest_site = (
            str(getattr(dest_row, "site_name", None) or "").strip()
            or str(dest_project.project_name or "").strip()
            or None
        )
        dest_circle = (
            str(getattr(dest_row, "circle", None) or "").strip()
            or source_line.get("circle_name")
        )
        return {
            "project_name": str(dest_project.project_name or "").strip() or None,
            "circle_name": dest_circle,
            "site_name": dest_site,
            "line_type": source_line.get("line_type"),
            "quantity": delta,
            "delivered_quantity": delta,
            "onsite_delivered_quantity": 0,
            "installed_quantity": 0,
            "customer_po_number": source_line.get("customer_po_number"),
            "document_date": source_line.get("document_date"),
            "delivery_date": delivery_date,
            "onsite_delivery_date": None,
            "installed_date": None,
            "delivery_waves": [
                {
                    "wave_no": 1,
                    "scm_quantity": delta,
                    "delivery_date": delivery_date,
                    "onsite_quantity": 0,
                    "onsite_iut_quantity": 0,
                    "onsite_delivery_date": None,
                    "installed_quantity": 0,
                    "installed_iut_quantity": 0,
                    "installed_date": None,
                    "mo_request": None,
                    "mo_request_date": None,
                }
            ],
            "iut_done": None,
            "iut_yes_at": None,
            "iut_new_site_name": None,
            "iut_original_site_name": None,
            "iut_quantity": None,
            "iut_transferred_quantity": None,
            "iut_transfer_dest_project_id": None,
            "iut_received_from_project_id": str(source_project.id),
            "iut_received_from_site": str(
                source_row.site_name
                or source_line.get("iut_original_site_name")
                or source_line.get("site_name")
                or source_project.project_name
                or ""
            ).strip()
            or None,
        }

    @classmethod
    def _merge_iut_po_into_dest(cls, dest_lines: list, incoming: dict) -> list:
        """Add SCM qty into an existing dest PO line when fingerprint matches; else append."""
        fp = cls._iut_po_fingerprint(incoming)
        out = [dict(line) if isinstance(line, dict) else line for line in dest_lines]
        add_qty = cls._line_qty_int(incoming.get("quantity"))
        if add_qty < 1 or not fp[0]:
            out.append(incoming)
            return out
        for line in out:
            if not isinstance(line, dict):
                continue
            if cls._iut_po_fingerprint(line) != fp:
                continue
            line["quantity"] = cls._line_qty_int(line.get("quantity")) + add_qty
            line["delivered_quantity"] = (
                cls._line_qty_int(line.get("delivered_quantity")) + add_qty
            )
            # Keep onsite/installed untouched — transferred qty is SCM-only.
            waves = line.get("delivery_waves")
            if isinstance(waves, list) and waves and isinstance(waves[0], dict):
                wave = dict(waves[0])
                wave["scm_quantity"] = cls._line_qty_int(wave.get("scm_quantity")) + add_qty
                if not wave.get("delivery_date"):
                    wave["delivery_date"] = incoming.get("delivery_date")
                line["delivery_waves"] = [wave] + [
                    dict(w) if isinstance(w, dict) else w for w in waves[1:]
                ]
            else:
                line["delivery_waves"] = incoming.get("delivery_waves")
                line["delivery_date"] = incoming.get("delivery_date")
            if not line.get("iut_received_from_project_id"):
                line["iut_received_from_project_id"] = incoming.get(
                    "iut_received_from_project_id"
                )
                line["iut_received_from_site"] = incoming.get("iut_received_from_site")
            return out
        out.append(incoming)
        return out

    def _resolve_iut_dest_project(
        self, ctx: TenantContext, project: PrjProject, dest_name: str
    ) -> PrjProject:
        dest = self._projects.find_by_project_name(
            ctx, dest_name, company_id=project.company_id
        )
        if dest is None:
            raise ValidationException(
                f"IUT destination project not found for '{dest_name}'. "
                "Pick an existing project from the New site list."
            )
        if dest.id == project.id:
            raise ValidationException(
                "IUT destination must be a different project than the source."
            )
        return dest

    def _apply_iut_po_line_transfers(
        self,
        ctx: TenantContext,
        project: PrjProject,
        source_row: PrjSiteInstallation,
        po_lines: list,
    ) -> tuple[list, list[dict]]:
        """Idempotently push untransferred PO IUT qty onto dest SCM (not onsite/install)."""
        if not isinstance(po_lines, list) or not po_lines:
            return list(po_lines or []), []

        applied: list[dict] = []
        # Cache dest project + site row per destination name
        dest_cache: dict[str, tuple[PrjProject, PrjSiteInstallation, list]] = {}
        out: list = []

        for line in po_lines:
            if not isinstance(line, dict):
                out.append(line)
                continue
            next_line = dict(line)
            if not engine._iut_done_is_yes(next_line.get("iut_done")):
                if engine._iut_done_is_no(next_line.get("iut_done")):
                    already = self._line_qty_int(
                        next_line.get("iut_transferred_quantity")
                    )
                    if already > 0:
                        raise ValidationException(
                            "Cannot mark IUT No after quantity was already transferred "
                            f"for PO line '{next_line.get('line_type') or '?'}'."
                        )
                out.append(next_line)
                continue

            line_label = str(next_line.get("line_type") or "PO")
            waves = engine.cap_iut_waves(
                engine.iut_waves_for_line(next_line),
                engine._line_iut_cap_qty(next_line),
            )
            for wave in waves:
                dest_name = wave["dest_site_name"]
                wanted = wave["quantity"]
                already = wave["transferred_quantity"]
                delta = wanted - already
                if not dest_name or delta <= 0:
                    continue

                dest_project = self._resolve_iut_dest_project(ctx, project, dest_name)
                stamped_dest = str(wave.get("dest_project_id") or "").strip()
                if stamped_dest and stamped_dest != str(dest_project.id) and already > 0:
                    raise ValidationException(
                        f"IUT wave {wave['wave_no']} of PO line '{line_label}' was "
                        "already transferred to a different project. Add a new wave "
                        "to send the remaining qty to another site."
                    )

                cache_key = str(dest_project.id)
                if cache_key not in dest_cache:
                    dest_site = self._repo.get_by_project(ctx, dest_project.id)
                    if dest_site is None:
                        raise ValidationException(
                            f"Destination project '{dest_project.project_name}' has no "
                            "site installation record yet."
                        )
                    dest_lines = list(dest_site.cloud_po_lines or [])
                    if not isinstance(dest_lines, list):
                        dest_lines = []
                    dest_cache[cache_key] = (dest_project, dest_site, dest_lines)

                dest_project, dest_site, dest_lines = dest_cache[cache_key]
                incoming = self._build_dest_po_line_from_transfer(
                    next_line,
                    delta=delta,
                    source_project=project,
                    source_row=source_row,
                    dest_project=dest_project,
                    dest_row=dest_site,
                )
                dest_lines = self._merge_iut_po_into_dest(dest_lines, incoming)
                dest_cache[cache_key] = (dest_project, dest_site, dest_lines)

                wave["transferred_quantity"] = wanted
                wave["dest_project_id"] = str(dest_project.id)
                wave["transfer_date"] = wave["transfer_date"] or date.today().isoformat()
                applied.append(
                    {
                        "kind": "po",
                        "line_label": f"{line_label} (wave {wave['wave_no']})",
                        "quantity": delta,
                        "dest_project_id": str(dest_project.id),
                        "dest_project_name": str(dest_project.project_name or dest_name),
                    }
                )
            engine.sync_iut_totals_from_waves(next_line, waves)
            out.append(next_line)

        for dest_project, dest_site, dest_lines in dest_cache.values():
            normalized = self._normalize_cloud_po_lines(dest_lines)
            self._repo.update(ctx, dest_site.id, cloud_po_lines=normalized)

        return out, applied

    def _maybe_apply_iut_transfers(
        self,
        ctx: TenantContext,
        project: PrjProject,
        row: PrjSiteInstallation,
        fields: dict,
        *,
        force: bool = False,
    ) -> list[dict]:
        """On an IUT form save (or complete_iut), move new wave qty to the destination.

        The IUT form can be saved while the workflow stage is still Survey/SCM
        (partial-completed stages run in parallel); it always sends
        ``iut_progress_status``, which other stage forms never send.
        """
        iut_form_save = "iut_progress_status" in fields
        if (
            not force
            and not iut_form_save
            and row.workflow_stage != SiteWorkflowStage.IUT.value
        ):
            return []

        applied: list[dict] = []

        if "cloud_po_lines" in fields or force:
            po_lines = fields.get("cloud_po_lines")
            if po_lines is None and force:
                po_lines = getattr(row, "cloud_po_lines", None)
            if isinstance(po_lines, list):
                stamped, po_applied = self._apply_iut_po_line_transfers(
                    ctx, project, row, po_lines
                )
                fields["cloud_po_lines"] = stamped
                applied.extend(po_applied)

        # Survey materials go into the destination's Survey lines (never its SCM).
        material_by_attr: dict[str, list] = {}
        for attr in self._MATERIAL_LINE_ATTRS:
            if attr in fields or force:
                material = fields.get(attr)
                if material is None and force:
                    material = getattr(row, attr, None)
                if isinstance(material, list):
                    material_by_attr[attr] = material
        if material_by_attr:
            stamped_materials, material_applied = self._apply_iut_material_transfers(
                ctx, project, row, material_by_attr
            )
            fields.update(stamped_materials)
            applied.extend(material_applied)

        if applied:
            logger.info(
                "IUT PO transfers applied project=%s count=%s details=%s",
                project.id,
                len(applied),
                applied,
            )
        return applied

    @staticmethod
    def _reject_completed_progress_with_remaining_qty(
        row: PrjSiteInstallation, fields: dict
    ) -> None:
        """Block Completed on SCM / Onsite / Installation while PO remaining qty > 0."""
        scm_status = fields.get("scm_progress_status")
        onsite_status = fields.get("onsite_delivery_progress_status")
        install_status = fields.get("installation_progress_status")
        if (
            scm_status != engine.PROGRESS_COMPLETED_STATUS
            and onsite_status != engine.PROGRESS_COMPLETED_STATUS
            and install_status != engine.PROGRESS_COMPLETED_STATUS
        ):
            return

        from types import SimpleNamespace

        merged = SimpleNamespace(
            cloud_po_lines=fields.get("cloud_po_lines", row.cloud_po_lines)
        )

        if scm_status == engine.PROGRESS_COMPLETED_STATUS:
            if not engine.cloud_po_lines_are_fully_delivered(merged):
                raise InvalidSiteInstallationState(
                    "Cannot mark SCM Completed until every PO quantity is delivered. "
                    "Use Partial completed so the next stage can still be assigned."
                )
        if onsite_status == engine.PROGRESS_COMPLETED_STATUS:
            if not engine.cloud_po_lines_are_fully_onsite(merged):
                raise InvalidSiteInstallationState(
                    "Cannot mark Onsite Delivery Completed until every PO quantity "
                    "is received on site. Use Partial completed so the next stage "
                    "can still be assigned."
                )
        if install_status == engine.PROGRESS_COMPLETED_STATUS:
            if not engine.cloud_po_lines_are_fully_installed(merged):
                raise InvalidSiteInstallationState(
                    "Cannot mark Installation Completed until every PO quantity "
                    "is installed. Use Partial completed for this delivery wave."
                )

    @staticmethod
    def _stamp_progress_finished_dates(row: PrjSiteInstallation, fields: dict) -> None:
        """When a step owner sets Partial completed or Completed, stamp the finished date."""
        today = date.today()
        for stage_key, progress_field in engine.STAGE_PROGRESS_FIELDS.items():
            if progress_field not in fields:
                continue
            status = fields.get(progress_field)
            if status not in engine.PROGRESS_UNLOCK_STATUSES:
                continue
            finished_field = engine.STAGE_DATE_FIELDS[stage_key][1]
            if finished_field in fields:
                continue
            if getattr(row, finished_field, None) is None:
                fields[finished_field] = today

    @staticmethod
    def _stamp_checkpoint_yes_at(row: PrjSiteInstallation, fields: dict) -> None:
        """Record ISO datetime when a checklist Yes is newly clicked; clear on No/unset."""
        touched = [
            name
            for name in engine.CHECKPOINT_YES_STAMP_FIELDS
            if name in fields
        ]
        if not touched:
            return
        existing = getattr(row, "checkpoint_yes_at", None)
        yes_at: dict[str, str] = (
            dict(existing) if isinstance(existing, dict) else {}
        )
        now_iso = datetime.now(timezone.utc).isoformat()
        changed = False
        for name in touched:
            new_val = fields.get(name)
            old_val = getattr(row, name, None)
            if new_val is True and old_val is not True:
                yes_at[name] = now_iso
                changed = True
            elif new_val is not True and name in yes_at:
                yes_at.pop(name, None)
                changed = True
        if changed:
            fields["checkpoint_yes_at"] = yes_at

    @staticmethod
    def _stamp_assignee_dates(row: PrjSiteInstallation, fields: dict) -> None:
        """When an assignee is first set, stamp that stage's assigned date."""
        today = date.today()
        for stage_key, assignee_field in engine.STAGE_ASSIGNEE_FIELDS.items():
            if assignee_field not in fields:
                continue
            next_assignee = fields.get(assignee_field)
            if not next_assignee:
                continue
            date_field = engine.STAGE_DATE_FIELDS[stage_key][0]
            if date_field in fields:
                continue
            if getattr(row, date_field, None) is None:
                fields[date_field] = today

    def update_by_project(
        self, ctx: TenantContext, project_id: UUID, **fields
    ) -> PrjSiteInstallation:
        row = self.get_by_project(ctx, project_id)
        return self.update(ctx, row.id, **fields)

    @staticmethod
    def _infer_saved_stage(row: PrjSiteInstallation, fields: dict) -> str | None:
        for stage_key, progress_field in engine.STAGE_PROGRESS_FIELDS.items():
            if progress_field in fields:
                return stage_key
        for stage_key, remarks_field in engine.STAGE_REMARKS_FIELDS.items():
            if remarks_field in fields:
                return stage_key
        for stage_key, checklist in engine.STAGE_CHECKLIST_NO_FIELDS.items():
            if any(field_name in fields for field_name, _ in checklist):
                return stage_key
        stage = row.workflow_stage
        if stage in engine.STAGE_PROGRESS_FIELDS:
            return stage
        if stage == SiteWorkflowStage.ONSITE.value:
            return SiteWorkflowStage.ONSITE_DELIVERY.value
        return None

    @staticmethod
    def _progress_status_label(status: str | None) -> str:
        if not status:
            return "Saved"
        return engine.PROGRESS_STATUS_LABELS.get(status, status.replace("_", " ").title())

    @staticmethod
    def _collect_checkpoint_answers(
        before: PrjSiteInstallation,
        after: PrjSiteInstallation,
        fields: dict,
        stage_key: str,
    ) -> tuple[list[str], list[str]]:
        """Return newly answered Yes and No checklist labels for this save."""
        yes_labels: list[str] = []
        no_labels: list[str] = []
        for field_name, label in engine.STAGE_CHECKLIST_NO_FIELDS.get(stage_key, ()):
            if field_name not in fields:
                continue
            after_val = getattr(after, field_name, None)
            before_val = getattr(before, field_name, None)
            if after_val is True and before_val is not True:
                yes_labels.append(label)
            elif after_val is False and before_val is not False:
                no_labels.append(label)
        return yes_labels, no_labels

    def _actor_display_name(self, ctx: TenantContext) -> str:
        if ctx.user_id is None:
            return "Assignee"
        from sqlalchemy import select

        from modules.foundation.models.security import SecUser

        user = self._db.scalar(
            select(SecUser).where(
                SecUser.id == ctx.user_id,
                SecUser.tenant_id == ctx.tenant_id,
                SecUser.is_deleted.is_(False),
            )
        )
        if user is None:
            return "Assignee"
        return (user.display_name or user.email or "Assignee").strip() or "Assignee"

    def _notify_stage_completion(
        self,
        ctx: TenantContext,
        project: PrjProject,
        before: PrjSiteInstallation | SimpleNamespace,
        after: PrjSiteInstallation,
        fields: dict,
        stage_key: str | None,
    ) -> None:
        """Email + in-app alert to step owner and project manager when a step is completed.

        Fires when progress newly becomes Partial completed or Completed (milestone unlock).
        """
        if stage_key is None:
            return
        progress_field = engine.STAGE_PROGRESS_FIELDS.get(stage_key)
        if not progress_field or progress_field not in fields:
            return
        new_status = fields.get(progress_field)
        if new_status not in engine.PROGRESS_UNLOCK_STATUSES:
            return
        previous = getattr(before, progress_field, None)
        if previous is None and stage_key in {
            SiteWorkflowStage.ONSITE_DELIVERY.value,
            SiteWorkflowStage.MATERIAL_HANDOVER.value,
        }:
            previous = getattr(before, "onsite_progress_status", None)
        if previous == new_status:
            return

        targets = self._stage_completion_mail_targets(ctx, project, after, stage_key)
        if not targets:
            return

        stage_label = self._stage_label_for_site(after, stage_key)
        progress_label = self._progress_status_label(str(new_status))
        site_name = after.site_name or after.document_number
        actor = self._actor_display_name(ctx)
        segment = engine.STAGE_FORM_SEGMENTS.get(stage_key, "")
        form_path = (
            f"/projects/projects/{after.project_id}/{segment}"
            if segment
            else f"/projects/projects/{after.project_id}"
        )
        saved_at = after.updated_at or datetime.now(timezone.utc)
        if saved_at.tzinfo is None:
            saved_at = saved_at.replace(tzinfo=timezone.utc)
        remarks = None
        remarks_field = engine.STAGE_REMARKS_FIELDS.get(stage_key)
        if remarks_field:
            raw = getattr(after, remarks_field, None)
            if isinstance(raw, str) and raw.strip():
                remarks = raw.strip()

        message = (
            f"{stage_label} has been marked {progress_label} on site {site_name}."
        )
        payload_base = {
            "kind": "site_stage_completed",
            "stage": stage_key,
            "stage_label": stage_label,
            "progress_status": new_status,
            "progress_status_label": progress_label,
            "site_installation_id": str(after.id),
            "document_number": after.document_number,
            "site_name": after.site_name,
            "project_id": str(after.project_id),
            "project_name": project.project_name,
            "form_path": form_path,
            "message": message,
            "remarks": remarks,
            "saved_at": saved_at.isoformat(),
            "actor_user_id": str(ctx.user_id) if ctx.user_id else None,
            "actor_name": actor,
        }

        notif_svc = NotificationService(self._db)
        for target in targets:
            if target.get("user_id") is not None:
                notif_svc.create(
                    ctx,
                    company_id=after.company_id,
                    branch_id=after.branch_id,
                    project_id=after.project_id,
                    notification_type="other",
                    recipient_user_id=target["user_id"],
                    recipient_employee_id=target.get("employee_id"),
                    payload_json=dict(payload_base),
                    delivery_status="sent",
                    sent_at=datetime.now(timezone.utc),
                    status="active",
                )
            self._maybe_email_stage_completed(ctx, str(target.get("email") or ""), payload_base)

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=after.id,
            operation=f"stage_completed_alert:{stage_key}",
            performed_by=ctx.user_id,
        )

    def _stage_completion_mail_targets(
        self,
        ctx: TenantContext,
        project: PrjProject,
        site: PrjSiteInstallation,
        stage_key: str,
    ) -> list[dict]:
        """Assigned step owner + project manager emails (excluding the acting user)."""
        employee_ids: list[UUID] = []

        assignee_field = engine.STAGE_ASSIGNEE_FIELDS.get(stage_key)
        assignee_id = getattr(site, assignee_field, None) if assignee_field else None
        if assignee_id is None and stage_key == SiteWorkflowStage.ONSITE_DELIVERY.value:
            assignee_id = getattr(site, "onsite_assignee_employee_id", None)
        if assignee_id is not None:
            employee_ids.append(assignee_id)

        pm_id = project.project_manager_employee_id
        if pm_id is not None and pm_id not in employee_ids:
            employee_ids.append(pm_id)

        actor_email = ""
        if ctx.user_id is not None:
            from sqlalchemy import select

            from modules.foundation.models.security import SecUser

            actor = self._db.scalar(
                select(SecUser).where(
                    SecUser.id == ctx.user_id,
                    SecUser.tenant_id == ctx.tenant_id,
                    SecUser.is_deleted.is_(False),
                )
            )
            if actor is not None:
                actor_email = (actor.email or "").strip().lower()

        by_email: dict[str, dict] = {}
        for emp_id in employee_ids:
            resolved = self._resolve_employee_recipient(ctx, emp_id)
            email = (
                (resolved.email if resolved else "") or self._employee_email(ctx, emp_id)
            ).strip().lower()
            if not email:
                continue
            if actor_email and email == actor_email:
                continue
            by_email[email] = {
                "email": email,
                "user_id": resolved.user_id if resolved else None,
                "employee_id": emp_id,
            }
        return list(by_email.values())

    def _notify_admins_stage_saved(
        self,
        ctx: TenantContext,
        project: PrjProject,
        before: PrjSiteInstallation | SimpleNamespace,
        after: PrjSiteInstallation,
        fields: dict,
        stage_key: str | None,
    ) -> None:
        """Fan-out stage-save alerts to Project module admins and the project manager."""
        if stage_key is None:
            return
        # Module admins editing as admin do not alert themselves / peers for their own edits
        if self._module_admin.is_admin(ctx):
            return
        # Only notify for actual stage owner work (progress / remarks / checklist)
        progress_field = engine.STAGE_PROGRESS_FIELDS.get(stage_key)
        remarks_field = engine.STAGE_REMARKS_FIELDS.get(stage_key)
        checklist_names = {name for name, _ in engine.STAGE_CHECKLIST_NO_FIELDS.get(stage_key, ())}
        relevant = False
        if progress_field and progress_field in fields:
            # Completion has its own owner+PM mail path
            if fields.get(progress_field) in engine.PROGRESS_UNLOCK_STATUSES:
                return
            relevant = True
        if remarks_field and remarks_field in fields:
            relevant = True
        if any(name in fields for name in checklist_names):
            relevant = True
        if not relevant:
            return

        recipients = self._stage_save_alert_recipients(ctx, project)
        if not recipients:
            return

        progress_raw = None
        if progress_field:
            progress_raw = getattr(after, progress_field, None) or fields.get(progress_field)
        progress_label = self._progress_status_label(
            str(progress_raw).strip() if progress_raw else None
        )
        stage_label = engine.STAGE_LABELS.get(stage_key, stage_key)
        if stage_key == SiteWorkflowStage.INSTALLATION.value and delivery_is_rack_only(
            after.delivery_type
        ):
            stage_label = "Installation"

        remarks = None
        if remarks_field:
            raw = getattr(after, remarks_field, None)
            if isinstance(raw, str) and raw.strip():
                remarks = raw.strip()

        yes_labels, no_labels = self._collect_checkpoint_answers(
            before, after, fields, stage_key
        )
        saved_at = after.updated_at or datetime.now(timezone.utc)
        if saved_at.tzinfo is None:
            saved_at = saved_at.replace(tzinfo=timezone.utc)
        actor = self._actor_display_name(ctx)
        site_name = after.site_name or after.document_number
        segment = engine.STAGE_FORM_SEGMENTS.get(stage_key, "")
        form_path = (
            f"/projects/projects/{after.project_id}/{segment}"
            if segment
            else f"/projects/projects/{after.project_id}"
        )

        bits: list[str] = []
        if yes_labels:
            bits.append(f"Yes: {', '.join(yes_labels)}")
        if no_labels:
            bits.append(f"No: {', '.join(no_labels)}")
        if bits:
            message = f"{stage_label} checkpoints updated on site {site_name} - {'; '.join(bits)}."
        else:
            message = f"{stage_label} has been marked {progress_label} on site {site_name}."
        payload_base = {
            "kind": "site_stage_saved",
            "stage": stage_key,
            "stage_label": stage_label,
            "progress_status": progress_raw,
            "progress_status_label": progress_label,
            "site_installation_id": str(after.id),
            "document_number": after.document_number,
            "site_name": after.site_name,
            "project_id": str(after.project_id),
            "project_name": project.project_name,
            "form_path": form_path,
            "message": message,
            "remarks": remarks,
            "yes_answers": yes_labels,
            "no_answers": no_labels,
            "saved_at": saved_at.isoformat(),
            "actor_user_id": str(ctx.user_id) if ctx.user_id else None,
            "actor_name": actor,
        }

        notif_svc = NotificationService(self._db)
        for recipient in recipients:
            notif_svc.create(
                ctx,
                company_id=after.company_id,
                branch_id=after.branch_id,
                project_id=after.project_id,
                notification_type="other",
                recipient_user_id=recipient.user_id,
                recipient_employee_id=recipient.employee_id,
                payload_json=dict(payload_base),
                delivery_status="sent",
                sent_at=datetime.now(timezone.utc),
                status="active",
            )
            self._maybe_email_stage_saved(ctx, recipient.email, payload_base)

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=after.id,
            operation=f"stage_saved_alert:{stage_key}",
            performed_by=ctx.user_id,
        )

    def _stage_save_alert_recipients(
        self,
        ctx: TenantContext,
        project: PrjProject,
    ) -> list:
        """Module admins + project manager (excluding the actor)."""
        from modules.project.service.project_module_admin import ProjectModuleAdminRecipient

        by_user: dict[UUID, ProjectModuleAdminRecipient] = {}
        for admin in self._module_admin.list_admin_recipients(ctx.tenant_id):
            if admin.user_id is not None:
                by_user[admin.user_id] = admin

        pm_id = project.project_manager_employee_id
        if pm_id is not None:
            pm = self._resolve_employee_recipient(ctx, pm_id)
            if pm is not None and pm.user_id is not None:
                by_user[pm.user_id] = pm

        actor_id = ctx.user_id
        return [
            r
            for r in by_user.values()
            if r.user_id is not None and (actor_id is None or r.user_id != actor_id)
        ]

    def _resolve_employee_recipient(self, ctx: TenantContext, employee_id: UUID):
        """Map master employee → foundation user email (CRM-style) for alerts.

        Prefer linked / matching SecUser email. If the employee has no login
        account but has a master email, still return that address so Hostinger
        SMTP assignment mail can go out (in-app requires user_id).
        """
        from sqlalchemy import select

        from modules.foundation.models.security import SecUser
        from modules.master_data.published import EmployeeRead
        from modules.project.service.project_module_admin import ProjectModuleAdminRecipient

        employee = self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == employee_id,
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )
        if employee is None:
            return None

        display = (
            f"{employee.first_name or ''} {employee.last_name or ''}".strip()
            or "Assignee"
        )
        employee_email = (employee.email or "").strip().lower()

        user = None
        if employee.user_id is not None:
            user = self._db.scalar(
                select(SecUser).where(
                    SecUser.id == employee.user_id,
                    SecUser.tenant_id == ctx.tenant_id,
                    SecUser.is_deleted.is_(False),
                )
            )
        if user is None and employee_email:
            from sqlalchemy import func

            user = self._db.scalar(
                select(SecUser).where(
                    SecUser.tenant_id == ctx.tenant_id,
                    SecUser.is_deleted.is_(False),
                    func.lower(SecUser.email) == employee_email,
                )
            )

        if user is not None:
            email = (user.email or employee_email or "").strip().lower()
            if not email:
                return None
            return ProjectModuleAdminRecipient(
                user_id=user.id if (user.status or "").lower() == "active" else None,
                email=email,
                display_name=(user.display_name or "").strip() or display,
                employee_id=employee.id,
            )

        if not employee_email:
            return None
        return ProjectModuleAdminRecipient(
            user_id=None,
            email=employee_email,
            display_name=display,
            employee_id=employee.id,
        )

    def _notify_assignees_on_assign(
        self,
        ctx: TenantContext,
        project: PrjProject,
        before: PrjSiteInstallation | SimpleNamespace,
        after: PrjSiteInstallation,
        fields: dict,
    ) -> None:
        """In-app + email when a stage owner is newly assigned or reassigned."""
        for stage_key, assignee_field in engine.STAGE_ASSIGNEE_FIELDS.items():
            if assignee_field not in fields:
                continue
            new_id = fields.get(assignee_field)
            if not new_id:
                continue
            try:
                new_uuid = new_id if isinstance(new_id, UUID) else UUID(str(new_id))
            except (TypeError, ValueError):
                continue
            old_id = getattr(before, assignee_field, None)
            if old_id is not None and old_id == new_uuid:
                continue
            self._notify_one_assignee_assigned(
                ctx,
                project,
                after,
                stage_key=stage_key,
                recipient_employee_id=new_uuid,
            )

    def _stage_label_for_site(self, site: PrjSiteInstallation, stage_key: str) -> str:
        stage_label = engine.STAGE_LABELS.get(stage_key, stage_key)
        if stage_key == SiteWorkflowStage.INSTALLATION.value and delivery_is_rack_only(
            site.delivery_type
        ):
            return "Installation"
        return stage_label

    def _employee_email(self, ctx: TenantContext, employee_id: UUID) -> str:
        employee = self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == employee_id,
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )
        if employee is None:
            return ""
        email = (employee.email or "").strip()
        if email.startswith("enc1:"):
            from modules.platform.encryption import decrypt_field

            email = (decrypt_field(email) or "").strip()
        if "@" not in email:
            return ""
        return email.lower()

    def _notify_one_assignee_assigned(
        self,
        ctx: TenantContext,
        project: PrjProject,
        site: PrjSiteInstallation,
        *,
        stage_key: str,
        recipient_employee_id: UUID,
    ) -> None:
        stage_label = self._stage_label_for_site(site, stage_key)
        site_name = site.site_name or site.document_number
        actor = self._actor_display_name(ctx)
        segment = engine.STAGE_FORM_SEGMENTS.get(stage_key, "")
        form_path = (
            f"/projects/projects/{site.project_id}/{segment}"
            if segment
            else f"/projects/projects/{site.project_id}"
        )
        jobs_path = "/projects/my-jobs"
        message = (
            f"You have been assigned as {stage_label} owner for site {site_name}."
        )
        payload = {
            "kind": "site_stage_assigned",
            "stage": stage_key,
            "stage_label": stage_label,
            "site_installation_id": str(site.id),
            "document_number": site.document_number,
            "site_name": site.site_name,
            "project_id": str(site.project_id),
            "project_name": project.project_name,
            "form_path": form_path,
            "jobs_path": jobs_path,
            "message": message,
            "actor_user_id": str(ctx.user_id) if ctx.user_id else None,
            "actor_name": actor,
            "assigned_at": datetime.now(timezone.utc).isoformat(),
        }

        recipient = self._resolve_employee_recipient(ctx, recipient_employee_id)
        # Prefer linked user email (CRM-style); fall back to master employee email.
        to_email = (
            (recipient.email if recipient else "")
            or self._employee_email(ctx, recipient_employee_id)
        ).strip()
        try:
            NotificationService(self._db).create(
                ctx,
                company_id=site.company_id,
                branch_id=site.branch_id,
                project_id=site.project_id,
                notification_type="other",
                recipient_user_id=recipient.user_id if recipient else None,
                recipient_employee_id=recipient_employee_id,
                payload_json=dict(payload),
                delivery_status="sent",
                sent_at=datetime.now(timezone.utc),
                status="active",
            )
        except Exception:  # noqa: BLE001 - in-app must not block SMTP assignment mail
            logger.exception(
                "In-app stage assigned alert failed employee=%s stage=%s",
                recipient_employee_id,
                stage_key,
            )

        self._maybe_email_stage_assigned(ctx, to_email, payload)

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=site.id,
            operation=f"stage_assigned_alert:{stage_key}",
            performed_by=ctx.user_id,
            new_value={"recipient_employee_id": str(recipient_employee_id)},
        )

    def _maybe_email_stage_assigned(
        self, ctx: TenantContext, to_email: str, payload: dict
    ) -> None:
        from core.config import settings

        if not settings.project_stage_email_notifications_enabled:
            logger.info(
                "Stage assigned email skipped: PROJECT_STAGE_EMAIL_NOTIFICATIONS_ENABLED=false"
            )
            return
        if not settings.smtp_configured:
            logger.warning(
                "Stage assigned email skipped: SMTP not configured "
                "(set SMTP_HOST / SMTP_FROM_ADDRESS for Hostinger)"
            )
            return
        to = (to_email or "").strip()
        if not to:
            logger.warning(
                "Stage assigned email skipped: no recipient email for stage=%s",
                payload.get("stage"),
            )
            return
        stage_label = str(payload.get("stage_label") or "Stage")
        site_name = str(payload.get("site_name") or payload.get("document_number") or "site")
        project_name = str(payload.get("project_name") or "")
        actor = str(payload.get("actor_name") or "Admin")
        form_path = str(
            payload.get("form_path") or payload.get("jobs_path") or "/projects/my-jobs"
        )
        from shared.email_utils import email_app_url

        deep_link = email_app_url(form_path)
        jobs_link = email_app_url(payload.get("jobs_path") or "/projects/my-jobs")

        body_html = "\n".join(
            [
                '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;'
                'line-height:1.5;color:#1a1a1a;max-width:640px;">',
                "<p>Hello,</p>",
                f"<p>You have been assigned as <strong>{stage_label}</strong> owner "
                "on <strong>iConnect Plus</strong>.</p>",
                f"<p>Site: {site_name}<br/>Project: {project_name}<br/>"
                f"Assigned by: {actor}</p>",
                f'<p><a href="{deep_link}">Open stage form</a> · '
                f'<a href="{jobs_link}">Open My Jobs</a></p>',
                "<p>Thanks,<br/><strong>iConnect Plus</strong></p>",
                "</div>",
            ]
        )
        subject = f"[iConnect Plus] Assigned: {stage_label} ({site_name})"

        try:
            from modules.foundation.service.notification_service import (
                NotificationService as FoundationNotificationService,
            )

            # Same Hostinger SMTP path CRM uses (Foundation NotificationService → SmtpEmailAdapter).
            FoundationNotificationService(self._db).send_email(
                tenant_id=ctx.tenant_id,
                to_address=to,
                subject=subject,
                body_html=body_html,
                event_type="project.site_stage_assigned",
                payload_json=dict(payload),
                created_by=ctx.user_id,
            )
        except Exception:  # noqa: BLE001 - email is best-effort
            logger.exception(
                "Stage assigned email failed to=%s stage=%s",
                to,
                payload.get("stage"),
            )

    def _maybe_email_stage_completed(
        self, ctx: TenantContext, to_email: str, payload: dict
    ) -> None:
        """Send milestone/step completion mail to step owner or project manager."""
        from core.config import settings

        if not settings.project_stage_email_notifications_enabled:
            return
        if not settings.smtp_configured:
            logger.warning("Stage completion email skipped: SMTP not configured")
            return
        to = (to_email or "").strip()
        if not to:
            return
        stage_label = str(payload.get("stage_label") or "Stage")
        progress = str(payload.get("progress_status_label") or "Completed")
        site_name = str(payload.get("site_name") or payload.get("document_number") or "site")
        project_name = str(payload.get("project_name") or "")
        actor = str(payload.get("actor_name") or "Assignee")
        saved_at = str(payload.get("saved_at") or "")
        remarks = payload.get("remarks")
        form_path = str(payload.get("form_path") or "/projects/my-jobs")
        from shared.email_utils import email_app_url

        deep_link = email_app_url(form_path)
        jobs_link = email_app_url("/projects/my-jobs")

        lines = [
            '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;'
            'line-height:1.5;color:#1a1a1a;max-width:640px;">',
            f"<p><strong>{stage_label}</strong> milestone has been marked "
            f"<strong>{progress}</strong> on <strong>iConnect Plus</strong>.</p>",
            f"<p>Site: {site_name}<br/>Project: {project_name}<br/>"
            f"Completed by: {actor}<br/>At: {saved_at}</p>",
        ]
        if remarks:
            lines.append(f"<p>Remarks: {remarks}</p>")
        lines.append(
            f'<p><a href="{deep_link}">Open stage</a> · '
            f'<a href="{jobs_link}">Open My Jobs</a></p>'
        )
        lines.append("<p>Thanks,<br/><strong>iConnect Plus</strong></p></div>")
        body_html = "\n".join(lines)
        subject = f"[iConnect Plus] {stage_label} {progress} ({site_name})"

        try:
            from modules.foundation.service.notification_service import (
                NotificationService as FoundationNotificationService,
            )

            FoundationNotificationService(self._db).send_email(
                tenant_id=ctx.tenant_id,
                to_address=to,
                subject=subject,
                body_html=body_html,
                event_type="project.site_stage_completed",
                payload_json=dict(payload),
                created_by=ctx.user_id,
            )
        except Exception as exc:  # noqa: BLE001 - email is best-effort
            import logging

            logging.getLogger(__name__).warning(
                "Stage completion email failed to=%s stage=%s: %s",
                to,
                payload.get("stage"),
                exc,
            )

    def _maybe_email_stage_saved(
        self, ctx: TenantContext, to_email: str, payload: dict
    ) -> None:
        from core.config import settings

        if not settings.project_stage_email_notifications_enabled:
            return
        if not settings.smtp_configured:
            logger.warning("Stage saved email skipped: SMTP not configured")
            return
        to = (to_email or "").strip()
        if not to:
            return
        stage_label = str(payload.get("stage_label") or "Stage")
        progress = str(payload.get("progress_status_label") or "Saved")
        site_name = str(payload.get("site_name") or payload.get("document_number") or "site")
        project_name = str(payload.get("project_name") or "")
        actor = str(payload.get("actor_name") or "Assignee")
        saved_at = str(payload.get("saved_at") or "")
        remarks = payload.get("remarks")
        yes_answers = payload.get("yes_answers") or []
        no_answers = payload.get("no_answers") or []
        form_path = str(payload.get("form_path") or "/projects/my-jobs")
        from shared.email_utils import email_app_url

        deep_link = email_app_url(form_path)
        jobs_link = email_app_url("/projects/my-jobs")

        lines = [
            '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;'
            'line-height:1.5;color:#1a1a1a;max-width:640px;">',
            f"<p><strong>{stage_label}</strong> has been marked "
            f"<strong>{progress}</strong> on <strong>iConnect Plus</strong>.</p>",
            f"<p>Site: {site_name}<br/>Project: {project_name}<br/>"
            f"Saved by: {actor}<br/>Saved at: {saved_at}</p>",
        ]
        if remarks:
            lines.append(f"<p>Remarks: {remarks}</p>")
        if yes_answers:
            joined = ", ".join(str(x) for x in yes_answers)
            lines.append(f"<p>Marked Yes: {joined}</p>")
        if no_answers:
            joined = ", ".join(str(x) for x in no_answers)
            lines.append(f"<p>Marked No: {joined}</p>")
        lines.append(
            f'<p><a href="{deep_link}">Open stage</a> · '
            f'<a href="{jobs_link}">Open My Jobs</a></p>'
        )
        lines.append("<p>Thanks,<br/><strong>iConnect Plus</strong></p></div>")
        body_html = "\n".join(lines)
        subject = f"[iConnect Plus] {stage_label} - {progress} ({site_name})"

        try:
            from modules.foundation.service.notification_service import (
                NotificationService as FoundationNotificationService,
            )

            FoundationNotificationService(self._db).send_email(
                tenant_id=ctx.tenant_id,
                to_address=to,
                subject=subject,
                body_html=body_html,
                event_type="project.site_stage_saved",
                payload_json=dict(payload),
                created_by=ctx.user_id,
            )
        except Exception as exc:  # noqa: BLE001 - email is best-effort
            import logging

            logging.getLogger(__name__).warning(
                "Stage save email failed to=%s stage=%s: %s",
                to,
                payload.get("stage"),
                exc,
            )

    def list_stage_save_alerts(self, ctx: TenantContext, *, limit: int = 50) -> list[dict]:
        """Stage-save alerts addressed to the signed-in user (admins and project managers)."""
        if ctx.user_id is None:
            return []
        cid = self._scope.resolve_list_company_id(ctx, None)
        rows = ProjectNotificationRepository(self._db).list_site_stage_save_alert_rows(
            ctx, cid, recipient_user_id=ctx.user_id, limit=limit
        )
        return [self._stage_save_alert_dict(row) for row in rows]

    def mark_stage_save_alert_read(self, ctx: TenantContext, notification_id: UUID) -> dict:
        if ctx.user_id is None:
            raise ForbiddenException("Sign in to manage stage alerts")
        repo = ProjectNotificationRepository(self._db)
        row = repo.get(ctx, notification_id)
        if row is None or row.recipient_user_id != ctx.user_id:
            raise NotFoundException("Stage alert not found")
        payload = row.payload_json if isinstance(row.payload_json, dict) else {}
        if payload.get("kind") != "site_stage_saved":
            raise NotFoundException("Stage alert not found")
        updated = repo.update(ctx, notification_id, delivery_status="read")
        if updated is None:
            raise NotFoundException("Stage alert not found")
        return self._stage_save_alert_dict(updated)

    @staticmethod
    def _stage_save_alert_dict(row) -> dict:
        payload = row.payload_json if isinstance(row.payload_json, dict) else {}
        yes_answers = payload.get("yes_answers") or []
        if not isinstance(yes_answers, list):
            yes_answers = []
        no_answers = payload.get("no_answers") or []
        if not isinstance(no_answers, list):
            no_answers = []
        saved_raw = payload.get("saved_at") or row.sent_at or row.created_at
        if isinstance(saved_raw, datetime):
            saved_at = saved_raw
        elif saved_raw:
            try:
                saved_at = datetime.fromisoformat(str(saved_raw).replace("Z", "+00:00"))
            except ValueError:
                saved_at = row.created_at
        else:
            saved_at = row.created_at
        try:
            project_id = UUID(str(payload.get("project_id") or row.project_id))
        except (TypeError, ValueError):
            project_id = row.project_id
        return {
            "id": row.id,
            "project_id": project_id,
            "project_name": str(payload.get("project_name") or ""),
            "stage": str(payload.get("stage") or ""),
            "stage_label": str(payload.get("stage_label") or payload.get("stage") or ""),
            "progress_status": payload.get("progress_status"),
            "progress_status_label": str(
                payload.get("progress_status_label") or "Saved"
            ),
            "message": str(payload.get("message") or ""),
            "remarks": payload.get("remarks"),
            "yes_answers": [str(x) for x in yes_answers if str(x).strip()],
            "no_answers": [str(x) for x in no_answers if str(x).strip()],
            "site_name": payload.get("site_name"),
            "document_number": payload.get("document_number"),
            "form_path": str(payload.get("form_path") or f"/projects/projects/{project_id}"),
            "actor_name": str(payload.get("actor_name") or "Assignee"),
            "saved_at": saved_at,
            "delivery_status": row.delivery_status,
            "unread": row.delivery_status != "read",
            "created_at": row.created_at,
            "sent_at": row.sent_at,
        }

    def blueprint(self, ctx: TenantContext, project_id: UUID) -> dict:
        row = self.get_or_bootstrap(ctx, project_id)
        data = engine.blueprint_state(row)
        project = self._projects.get(ctx, project_id)
        pm_id = project.project_manager_employee_id if project is not None else None

        assignments = data.get("stage_assignments") or []
        employee_ids = {
            a["assignee_employee_id"] for a in assignments if a.get("assignee_employee_id")
        }
        if pm_id is not None:
            employee_ids.add(pm_id)
        names = self._employee_display_names(ctx, employee_ids)
        for assignment in assignments:
            assignment["assignee_name"] = names.get(assignment.get("assignee_employee_id"))

        can_skip = False
        if project is not None and row.status == SiteInstallationStatus.ACTIVE.value:
            try:
                self._ensure_admin_or_project_manager(ctx, project)
                can_skip = True
            except Exception:  # noqa: BLE001 - read-only view must still load
                can_skip = False

        data["project_manager_employee_id"] = pm_id
        data["project_manager_name"] = names.get(pm_id) if pm_id is not None else None
        data["can_skip_steps"] = can_skip
        return data

    def _employee_display_names(
        self, ctx: TenantContext, employee_ids: set
    ) -> dict:
        """Employee id → "First Last" straight from the employee master (any module)."""
        if not employee_ids:
            return {}
        from sqlalchemy import select

        from modules.master_data.published import EmployeeRead

        rows = self._db.scalars(
            select(EmployeeRead).where(
                EmployeeRead.id.in_(list(employee_ids)),
                EmployeeRead.tenant_id == ctx.tenant_id,
            )
        ).all()
        names: dict = {}
        for employee in rows:
            name = f"{employee.first_name or ''} {employee.last_name or ''}".strip()
            names[employee.id] = (
                name or (employee.employee_code or "").strip() or str(employee.id)
            )
        return names

    def advance(
        self, ctx: TenantContext, project_id: UUID, action: str
    ) -> PrjSiteInstallation:
        row = self.get_by_project(ctx, project_id)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        self._ensure_can_run_advance_action(ctx, row, project, action)
        if row.status == SiteInstallationStatus.CANCELLED.value:
            raise InvalidSiteInstallationState("Cancelled site installation cannot advance")

        engine.assert_advance_gates(row, action)
        updates: dict = {
            **engine.stage_date_updates_for_action(action, date.today()),
        }
        new_stage = engine.workflow_stage_after_action(
            row.workflow_stage, action, row.delivery_type
        )
        if new_stage is not None:
            updates["workflow_stage"] = engine.next_unskipped_stage(row, new_stage)
        final_stage = updates.get("workflow_stage", row.workflow_stage)
        # Keep survey start = creation day if somehow missing when entering survey work
        if (
            final_stage == SiteWorkflowStage.SURVEY.value
            and getattr(row, "survey_assigned_date", None) is None
        ):
            updates["survey_assigned_date"] = date.today()
        # Auto-assign SCM to temporary SCM head when Survey completes / SCM is entered
        if final_stage == SiteWorkflowStage.SCM.value:
            scm_owner = self._resolve_scm_head_employee_id(ctx)
            if scm_owner is not None and not getattr(row, "scm_assignee_employee_id", None):
                updates["scm_assignee_employee_id"] = scm_owner
            if getattr(row, "scm_assigned_date", None) is None:
                updates["scm_assigned_date"] = date.today()
        # Auto-assign IUT to the Project Manager when SCM completes
        if action == "complete_scm" and project.project_manager_employee_id:
            if not getattr(row, "iut_assignee_employee_id", None):
                updates["iut_assignee_employee_id"] = project.project_manager_employee_id
            if getattr(row, "iut_assigned_date", None) is None:
                updates["iut_assigned_date"] = date.today()
        # Apply per-line IUT site overwrite, then auto-assign Onsite Delivery to PM
        iut_transfers: list[dict] = []
        if action == "complete_iut":
            lines = getattr(row, "cloud_po_lines", None) or []
            if isinstance(lines, list) and lines:
                updates["cloud_po_lines"] = engine.apply_iut_site_overwrites(lines)
            for material_attr in (
                "cable_lines",
                "industrial_socket_lines",
                "lug_lines",
            ):
                material_lines = getattr(row, material_attr, None) or []
                if isinstance(material_lines, list) and material_lines:
                    updates[material_attr] = engine.apply_iut_site_overwrites(
                        material_lines, material=True
                    )
            # Cross-project PO transfer (Survey materials stamped only).
            iut_transfers = self._maybe_apply_iut_transfers(
                ctx, project, row, updates, force=True
            )
            if project.project_manager_employee_id:
                if not getattr(row, "onsite_delivery_assignee_employee_id", None):
                    updates["onsite_delivery_assignee_employee_id"] = (
                        project.project_manager_employee_id
                    )
                if getattr(row, "onsite_delivery_assigned_date", None) is None:
                    updates["onsite_delivery_assigned_date"] = date.today()
        if final_stage == SiteWorkflowStage.COMPLETED.value:
            updates["status"] = SiteInstallationStatus.COMPLETED.value
            project = self._projects.get(ctx, project_id)
            if project is not None and project.status not in {
                ProjectStatus.COMPLETED.value,
                ProjectStatus.CLOSED.value,
                ProjectStatus.CANCELLED.value,
            }:
                self._projects.update(
                    ctx,
                    project_id,
                    status=ProjectStatus.COMPLETED.value,
                )

        # Activate matching phase when entering a stage
        self._sync_phase_status(ctx, project_id, final_stage)

        updated = self._repo.update(ctx, row.id, **updates)
        if updated is None:
            raise NotFoundException("Site installation not found")
        if iut_transfers:
            setattr(updated, "iut_transfers_applied", iut_transfers)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation=f"advance:{action}",
            performed_by=ctx.user_id,
        )
        return updated

    def _ensure_admin_or_project_manager(
        self, ctx: TenantContext, project: PrjProject
    ) -> None:
        if self._module_admin.is_admin(ctx):
            return
        employee_id = self._assignment.resolve_employee_id(ctx)
        pm_id = project.project_manager_employee_id
        if employee_id is None or pm_id is None or employee_id != pm_id:
            raise ForbiddenException(
                "Only the Project Management admin or this project's manager can skip steps"
            )

    @staticmethod
    def _skippable_stage(stage: str) -> str:
        key = (stage or "").strip()
        if key == SiteWorkflowStage.ONSITE.value:
            key = SiteWorkflowStage.ONSITE_DELIVERY.value
        if key not in engine.ASSIGNABLE_STAGE_ORDER:
            raise ValidationException(f"'{stage}' is not a Project Tracking step")
        return key

    def _load_for_skip(
        self, ctx: TenantContext, project_id: UUID
    ) -> tuple[PrjSiteInstallation, PrjProject]:
        row = self.get_by_project(ctx, project_id)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        self._ensure_admin_or_project_manager(ctx, project)
        if row.status != SiteInstallationStatus.ACTIVE.value:
            raise InvalidSiteInstallationState(
                "Steps can only be skipped on an active site installation"
            )
        return row, project

    def skip_stage(
        self,
        ctx: TenantContext,
        project_id: UUID,
        stage: str,
        reason: str | None = None,
    ) -> PrjSiteInstallation:
        """Mark one Project Tracking step Skipped and assign it to whoever skipped it."""
        row, project = self._load_for_skip(ctx, project_id)
        stage = self._skippable_stage(stage)
        if engine.is_stage_skipped(row, stage):
            raise InvalidSiteInstallationState("This step is already skipped")
        skipper_id = (
            self._assignment.resolve_employee_id(ctx)
            or project.project_manager_employee_id
        )
        if skipper_id is None:
            raise ValidationException(
                "Your login is not linked to an employee, and this project has no manager"
            )

        progress_field = engine.STAGE_PROGRESS_FIELDS[stage]
        assignee_field = engine.STAGE_ASSIGNEE_FIELDS[stage]
        assigned_field, finished_field = engine.STAGE_DATE_FIELDS[stage]
        previous_assignee = getattr(row, assignee_field, None)
        previous_finished = getattr(row, finished_field, None)
        today = date.today()

        skip_info: dict = {
            "reason": (reason or "").strip() or None,
            "skipped_by": str(ctx.user_id) if ctx.user_id else None,
            "skipped_at": datetime.now(timezone.utc).isoformat(),
            "previous_progress_status": getattr(row, progress_field, None),
            "previous_assignee_employee_id": (
                str(previous_assignee) if previous_assignee else None
            ),
            "previous_finished_date": (
                previous_finished.isoformat() if previous_finished else None
            ),
        }
        updates: dict = {
            progress_field: engine.PROGRESS_SKIPPED_STATUS,
            assignee_field: skipper_id,
            assigned_field: today,
            finished_field: today,
        }

        current = row.workflow_stage
        if current == SiteWorkflowStage.ASSIGNMENT.value:
            current = SiteWorkflowStage.SURVEY.value
        if current == SiteWorkflowStage.ONSITE.value:
            current = SiteWorkflowStage.ONSITE_DELIVERY.value
        if current == stage:
            overlay = SimpleNamespace(
                **{
                    field: getattr(row, field, None)
                    for field in engine.STAGE_PROGRESS_FIELDS.values()
                }
            )
            setattr(overlay, progress_field, engine.PROGRESS_SKIPPED_STATUS)
            next_stage = engine.next_unskipped_stage(overlay, stage)
            if next_stage != stage:
                updates["workflow_stage"] = next_stage
                skip_info["workflow_moved_from"] = row.workflow_stage
                skip_info["workflow_moved_to"] = next_stage

        skips = dict(row.stage_skips or {})
        skips[stage] = skip_info
        updates["stage_skips"] = skips

        updated = self._repo.update(ctx, row.id, **updates)
        if updated is None:
            raise NotFoundException("Site installation not found")
        if "workflow_stage" in updates:
            self._sync_phase_status(ctx, project_id, updates["workflow_stage"])
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation=f"skip_stage:{stage}",
            performed_by=ctx.user_id,
        )
        return updated

    def unskip_stage(
        self, ctx: TenantContext, project_id: UUID, stage: str
    ) -> PrjSiteInstallation:
        """Undo a skip: the step goes back to its earlier progress (Pending if none)."""
        row, _project = self._load_for_skip(ctx, project_id)
        stage = self._skippable_stage(stage)
        if not engine.is_stage_skipped(row, stage):
            raise InvalidSiteInstallationState("This step is not skipped")

        skips = dict(row.stage_skips or {})
        info = skips.pop(stage, None)
        if not isinstance(info, dict):
            info = {}
        progress_field = engine.STAGE_PROGRESS_FIELDS[stage]
        _assigned_field, finished_field = engine.STAGE_DATE_FIELDS[stage]

        previous_progress = info.get("previous_progress_status")
        if previous_progress == engine.PROGRESS_SKIPPED_STATUS:
            previous_progress = None
        previous_finished = info.get("previous_finished_date")
        updates: dict = {
            progress_field: previous_progress,
            finished_field: (
                date.fromisoformat(previous_finished) if previous_finished else None
            ),
            "stage_skips": skips,
        }
        previous_assignee = info.get("previous_assignee_employee_id")
        if previous_assignee:
            updates[engine.STAGE_ASSIGNEE_FIELDS[stage]] = UUID(previous_assignee)
        moved_to = info.get("workflow_moved_to")
        moved_from = info.get("workflow_moved_from")
        if moved_to and moved_from and row.workflow_stage == moved_to:
            updates["workflow_stage"] = moved_from

        updated = self._repo.update(ctx, row.id, **updates)
        if updated is None:
            raise NotFoundException("Site installation not found")
        if "workflow_stage" in updates:
            self._sync_phase_status(ctx, project_id, updates["workflow_stage"])
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation=f"unskip_stage:{stage}",
            performed_by=ctx.user_id,
        )
        return updated

    @staticmethod
    def _guard_skipped_stage_progress(row: PrjSiteInstallation, fields: dict) -> None:
        """Skip / Unskip only through their own actions, never via a stage form save."""
        for stage, progress_field in engine.STAGE_PROGRESS_FIELDS.items():
            if progress_field not in fields:
                continue
            incoming = fields[progress_field]
            current = getattr(row, progress_field, None)
            if incoming == current:
                continue
            if incoming == engine.PROGRESS_SKIPPED_STATUS:
                raise InvalidSiteInstallationState(
                    "Use Skip in Project Tracking to skip a step"
                )
            if current == engine.PROGRESS_SKIPPED_STATUS:
                raise InvalidSiteInstallationState(
                    f"{engine.STAGE_LABELS.get(stage, stage)} is skipped. "
                    "Unskip it in Project Tracking before editing."
                )

    _CANCEL_IUT_FIELDS = frozenset(
        {
            "cloud_po_lines",
            "cable_lines",
            "industrial_socket_lines",
            "lug_lines",
            "iut_attachment_name",
            "iut_remarks",
        }
    )

    @classmethod
    def _ensure_cancel_transfers_everything(
        cls, row: PrjSiteInstallation, updates: dict
    ) -> None:
        """A cancelled project must not keep stock: every delivered qty needs a wave."""
        pending: list[str] = []
        sources = [("cloud_po_lines", False)] + [
            (attr, True) for attr in cls._MATERIAL_LINE_ATTRS
        ]
        for attr, material in sources:
            lines = updates.get(attr, getattr(row, attr, None))
            if not isinstance(lines, list):
                continue
            for line in lines:
                if not isinstance(line, dict):
                    continue
                cap = (
                    engine._material_iut_cap_qty(line)
                    if material
                    else engine._line_iut_cap_qty(line)
                )
                if cap <= 0:
                    continue
                planned = 0
                if engine._iut_done_is_yes(line.get("iut_done")):
                    planned = sum(
                        w["quantity"]
                        for w in engine.cap_iut_waves(engine.iut_waves_for_line(line), cap)
                        if w["dest_site_name"]
                    )
                if planned < cap:
                    label = str(line.get("line_type") or line.get("type") or "line")
                    pending.append(f"{label} ({cap - planned} remaining)")
        if pending:
            raise ValidationException(
                "Transfer the full quantity of every line before cancelling the project. "
                "Still at this site: " + ", ".join(pending)
            )

    def cancel_project(
        self, ctx: TenantContext, project_id: UUID, **fields
    ) -> PrjSiteInstallation:
        """Admin: move material out via IUT, then end the project as cancelled.

        IUT transfers run regardless of the current workflow stage so stock can
        leave a project cancelled at Survey / SCM / Onsite too.
        """
        self._module_admin.ensure_admin(ctx)
        row = self.get_by_project(ctx, project_id)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        if (
            row.status != SiteInstallationStatus.ACTIVE.value
            or row.workflow_stage == SiteWorkflowStage.COMPLETED.value
        ):
            raise InvalidSiteInstallationState(
                "Only an active site installation can be cancelled"
            )
        if project.status in {
            ProjectStatus.COMPLETED.value,
            ProjectStatus.CLOSED.value,
            ProjectStatus.CANCELLED.value,
        }:
            raise InvalidSiteInstallationState(
                "Project is already completed, closed or cancelled"
            )

        updates = {k: v for k, v in fields.items() if k in self._CANCEL_IUT_FIELDS}
        self._preserve_received_material_rows(row, updates)
        self._apply_material_line_side_effects(updates)
        self._merge_iut_stamps_from_existing(row, updates)
        if isinstance(updates.get("cloud_po_lines"), list):
            updates["cloud_po_lines"] = engine.apply_iut_site_overwrites(
                updates["cloud_po_lines"]
            )
        for material_attr in self._MATERIAL_LINE_ATTRS:
            if isinstance(updates.get(material_attr), list):
                updates[material_attr] = engine.apply_iut_site_overwrites(
                    updates[material_attr], material=True
                )
        self._ensure_cancel_transfers_everything(row, updates)
        iut_transfers = self._maybe_apply_iut_transfers(
            ctx, project, row, updates, force=True
        )

        today = date.today()
        updates["status"] = SiteInstallationStatus.CANCELLED.value
        if getattr(row, "iut_finished_date", None) is None:
            updates["iut_finished_date"] = today

        ProjectEngine().cancel(project)
        self._projects.update(
            ctx,
            project_id,
            status=ProjectStatus.CANCELLED.value,
            actual_end_date=project.actual_end_date or today,
        )
        for phase in self._phases.list_rows(ctx, project.company_id):
            if phase.project_id != project_id:
                continue
            if phase.status in {
                ProjectPhaseStatus.PLANNED.value,
                ProjectPhaseStatus.ACTIVE.value,
            }:
                self._phases.update(
                    ctx, phase.id, status=ProjectPhaseStatus.CANCELLED.value
                )

        updated = self._repo.update(ctx, row.id, **updates)
        if updated is None:
            raise NotFoundException("Site installation not found")
        setattr(updated, "iut_transfers_applied", iut_transfers or None)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation="cancel_project",
            performed_by=ctx.user_id,
        )
        return updated

    # ------------------------------------------------------------------
    # Customer work completion certificate
    # ------------------------------------------------------------------
    def completion_certificate(self, ctx: TenantContext, project_id: UUID) -> dict:
        """Certificate payload for print / download plus its sign-off state."""
        row = self.get_by_project(ctx, project_id)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")
        return {
            "project_id": project_id,
            "project_name": project.project_name,
            "site_name": row.site_name or row.document_number,
            "document_number": row.document_number,
            "certificate_number": row.completion_certificate_number,
            "issued_at": row.completion_certificate_issued_at,
            "signed": bool(row.completion_certificate_signed),
            "signed_date": row.completion_certificate_signed_date,
            "signatory_name": row.completion_certificate_signatory,
            "attachment_name": row.completion_certificate_attachment_name,
            "declaration": (
                f"This is to certify that the project \"{project.project_name}\" "
                "has been completed successfully."
            ),
        }

    def issue_completion_certificate(self, ctx: TenantContext, project_id: UUID) -> dict:
        """Generate the certificate the customer signs at handover."""
        row = self.get_by_project(ctx, project_id)
        if row.workflow_stage not in {
            SiteWorkflowStage.ACCEPTANCE.value,
            SiteWorkflowStage.COMPLETED.value,
        }:
            raise InvalidSiteInstallationState(
                "The completion certificate is issued at the Acceptance stage"
            )
        if not row.completion_certificate_number:
            self._repo.update(
                ctx,
                row.id,
                completion_certificate_number=f"WCC/{row.document_number}",
                completion_certificate_issued_at=datetime.now(timezone.utc),
            )
            self._audit.log_entity_change(
                tenant_id=ctx.tenant_id,
                entity_name="prj_site_installation",
                entity_id=row.id,
                operation="issue_completion_certificate",
                performed_by=ctx.user_id,
            )
        return self.completion_certificate(ctx, project_id)

    def record_completion_signoff(
        self,
        ctx: TenantContext,
        project_id: UUID,
        *,
        signatory_name: str,
        signed_date: date | None = None,
        attachment_name: str | None = None,
    ) -> dict:
        """Log the customer's signature on the completion certificate."""
        row = self.get_by_project(ctx, project_id)
        if not row.completion_certificate_number:
            raise InvalidSiteInstallationState(
                "Issue the completion certificate before recording the customer sign-off"
            )
        name = (signatory_name or "").strip()
        if not name:
            raise InvalidSiteInstallationState("Customer signatory name is required")
        self._repo.update(
            ctx,
            row.id,
            completion_certificate_signed=True,
            completion_certificate_signed_date=signed_date or date.today(),
            completion_certificate_signatory=name,
            completion_certificate_attachment_name=(attachment_name or "").strip() or None,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation="completion_certificate_signed",
            performed_by=ctx.user_id,
            new_value={"signatory_name": name},
        )
        return self.completion_certificate(ctx, project_id)

    # ------------------------------------------------------------------
    # Stage evidence attachments (file bytes + name on site row)
    # ------------------------------------------------------------------
    def _stage_attachment_dir(self, project_id: UUID, field: str) -> Path:
        if field not in _STAGE_ATTACHMENT_FIELDS or not _SAFE_FIELD_RE.match(field):
            raise ValidationException("Unknown stage attachment field")
        root = (
            settings.resolved_project_tracker_upload_root
            / "site-stage-attachments"
            / str(project_id)
            / field
        )
        root.mkdir(parents=True, exist_ok=True)
        return root

    def _stage_attachment_path(self, project_id: UUID, field: str) -> Path | None:
        directory = self._stage_attachment_dir(project_id, field)
        meta = directory / ".meta"
        if not meta.is_file():
            return None
        stored_name = meta.read_text(encoding="utf-8").strip()
        if not stored_name:
            return None
        path = directory / stored_name
        return path if path.is_file() else None

    def upload_stage_attachment(
        self,
        ctx: TenantContext,
        project_id: UUID,
        *,
        field: str,
        file_name: str,
        content_base64: str,
        content_type: str | None = None,
    ) -> dict:
        """Persist evidence bytes for a workflow step and update the name column."""
        row = self.get_by_project(ctx, project_id)
        field = (field or "").strip()
        if field not in _STAGE_ATTACHMENT_FIELDS:
            raise ValidationException("Unknown stage attachment field")
        try:
            raw = base64.b64decode(content_base64, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValidationException("Invalid attachment file data") from exc
        try:
            safe_name, media = validate_upload(
                file_name=file_name,
                content_type=content_type,
                raw=raw,
                max_bytes=25 * 1024 * 1024,
            )
        except UnsafeUploadError as exc:
            raise ValidationException(str(exc)) from exc

        directory = self._stage_attachment_dir(project_id, field)
        # Replace any prior evidence for this step.
        for existing in directory.iterdir():
            if existing.is_file():
                existing.unlink(missing_ok=True)
        dest = directory / safe_name
        dest.write_bytes(raw)
        (directory / ".meta").write_text(safe_name, encoding="utf-8")

        self._repo.update(ctx, row.id, **{field: safe_name})
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation="upload_stage_attachment",
            performed_by=ctx.user_id,
            new_value={"field": field, "file_name": safe_name},
        )
        return {
            "field": field,
            "file_name": safe_name,
            "stored": True,
            "content_type": media or content_type,
        }

    def get_stage_attachment_file(
        self, ctx: TenantContext, project_id: UUID, field: str
    ) -> tuple[str, Path, str | None]:
        """Return (file_name, path, content_type) for download."""
        row = self.get_by_project(ctx, project_id)
        field = (field or "").strip()
        if field not in _STAGE_ATTACHMENT_FIELDS:
            raise ValidationException("Unknown stage attachment field")
        path = self._stage_attachment_path(project_id, field)
        display_name = getattr(row, field, None)
        if path is None:
            raise NotFoundException(
                "Attachment file is not available for download. Re-upload the file."
            )
        name = (
            path.name
            if not (isinstance(display_name, str) and display_name.strip())
            else display_name.strip()
        )
        return name, path, None

    def _resolve_scm_head_employee_id(self, ctx: TenantContext) -> UUID | None:
        """Temporary SCM owner for testing - prefer known employee id, else email."""
        by_id = self._db.scalar(
            select(EmployeeRead.id).where(
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
                EmployeeRead.id == SCM_HEAD_EMPLOYEE_ID,
            )
        )
        if by_id is not None:
            return by_id
        email = SCM_HEAD_EMAIL.strip().lower()
        return self._db.scalar(
            select(EmployeeRead.id).where(
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
                func.lower(EmployeeRead.email) == email,
            )
        )

    def follow_up_stage(
        self,
        ctx: TenantContext,
        project_id: UUID,
        stage: str,
        note: str | None = None,
    ) -> dict:
        """Create a project notification for the assignee of a delivery stage."""
        self._module_admin.ensure_admin(ctx)
        row = self.get_by_project(ctx, project_id)
        stage_key = stage.strip().lower()
        if stage_key == "configuration":
            stage_key = SiteWorkflowStage.INSTALLATION.value
        field = engine.STAGE_ASSIGNEE_FIELDS.get(stage_key)
        if not field:
            raise InvalidSiteInstallationState(
                f"Follow-up is not available for stage '{stage}'"
            )
        recipient_id = getattr(row, field, None)
        if recipient_id is None:
            raise InvalidSiteInstallationState(
                f"No assignee set for {engine.STAGE_LABELS.get(stage_key, stage_key)}"
            )

        stage_label = engine.STAGE_LABELS.get(stage_key, stage_key)
        if stage_key == SiteWorkflowStage.INSTALLATION.value and delivery_is_rack_only(
            row.delivery_type
        ):
            stage_label = "Installation"

        site_name = row.site_name or row.document_number
        note_text = note.strip() if note and note.strip() else None
        message = f"Follow-up requested for {stage_label} on site {site_name}."
        notification = NotificationService(self._db).create(
            ctx,
            company_id=row.company_id,
            branch_id=row.branch_id,
            project_id=project_id,
            notification_type="other",
            recipient_employee_id=recipient_id,
            payload_json={
                "kind": "site_stage_follow_up",
                "stage": stage_key,
                "stage_label": stage_label,
                "site_installation_id": str(row.id),
                "document_number": row.document_number,
                "site_name": row.site_name,
                "message": message,
                "note": note_text,
                "sender_user_id": str(ctx.user_id) if ctx.user_id else None,
            },
            delivery_status="sent",
            sent_at=datetime.now(timezone.utc),
            status="active",
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation=f"follow_up:{stage_key}",
            performed_by=ctx.user_id,
        )
        return {
            "stage": stage_key,
            "stage_label": stage_label,
            "recipient_employee_id": recipient_id,
            "notification_id": notification.id,
            "message": message,
        }

    def notify_no_answers(
        self,
        ctx: TenantContext,
        project_id: UUID,
        stage: str,
        items: list[dict],
    ) -> dict:
        """Notify the project manager when a stage owner marks checklist items as No."""
        row = self.get_by_project(ctx, project_id)
        project = self._projects.get(ctx, project_id)
        if project is None:
            raise NotFoundException("Project not found")

        stage_key = stage.strip().lower()
        if stage_key == "configuration":
            stage_key = SiteWorkflowStage.INSTALLATION.value
        stage_label = engine.STAGE_LABELS.get(stage_key, stage_key)

        recipient_id = project.project_manager_employee_id
        if recipient_id is None:
            # Fall back to any module admin path - still persist for portfolio inbox if no PM
            raise InvalidSiteInstallationState(
                "Project manager is not set - cannot notify admin of No answers"
            )

        labels = [
            str(item.get("label") or item.get("field") or "").strip()
            for item in (items or [])
            if isinstance(item, dict)
        ]
        labels = [label for label in labels if label]
        if not labels:
            raise InvalidSiteInstallationState("No 'No' answers were provided")

        site_name = row.site_name or row.document_number
        joined = ", ".join(labels)
        message = (
            f"{stage_label} on site {site_name}: assignee marked No for {joined}."
        )
        notification = NotificationService(self._db).create(
            ctx,
            company_id=row.company_id,
            branch_id=row.branch_id,
            project_id=project_id,
            notification_type="other",
            recipient_employee_id=recipient_id,
            payload_json={
                "kind": "site_stage_no_answer",
                "stage": stage_key,
                "stage_label": stage_label,
                "site_installation_id": str(row.id),
                "document_number": row.document_number,
                "site_name": row.site_name,
                "message": message,
                "items": labels,
                "sender_user_id": str(ctx.user_id) if ctx.user_id else None,
            },
            delivery_status="sent",
            sent_at=datetime.now(timezone.utc),
            status="active",
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_site_installation",
            entity_id=row.id,
            operation=f"notify_no_answers:{stage_key}",
            performed_by=ctx.user_id,
        )
        return {
            "stage": stage_key,
            "stage_label": stage_label,
            "recipient_employee_id": recipient_id,
            "notification_id": notification.id,
            "message": message,
        }

    def list_follow_ups(self, ctx: TenantContext, project_id: UUID) -> list[dict]:
        """Return site-stage follow-up notifications for a project (newest first)."""
        self.get_by_project(ctx, project_id)
        rows = ProjectNotificationRepository(self._db).list_site_follow_ups(ctx, project_id)
        return [self._follow_up_item_dict(row) for row in rows]

    def list_portfolio_follow_ups(self, ctx: TenantContext) -> list[dict]:
        """Module admin: follow-ups sent. Members: follow-ups received for their employee."""
        cid = self._scope.resolve_list_company_id(ctx, None)
        repo = ProjectNotificationRepository(self._db)
        if self._module_admin.is_admin(ctx):
            if ctx.user_id is None:
                return []
            rows = repo.list_site_stage_follow_up_rows(
                ctx, cid, created_by_user_id=ctx.user_id
            )
        else:
            employee_id = self._assignment.resolve_employee_id(ctx)
            if employee_id is None:
                return []
            rows = repo.list_site_stage_follow_up_rows(
                ctx, cid, recipient_employee_id=employee_id
            )
            allowed = self._assignment.assigned_project_ids(ctx, cid)
            rows = [r for r in rows if r.project_id in allowed]

        out: list[dict] = []
        for row in rows:
            project = self._projects.get(ctx, row.project_id)
            if project is None:
                continue
            item = self._follow_up_item_dict(row)
            item["project_id"] = row.project_id
            item["project_name"] = project.project_name
            out.append(item)
        return out

    def reply_to_follow_up(self, ctx: TenantContext, notification_id: UUID, body: str) -> dict:
        """Stage assignee replies to an admin follow-up notification."""
        from uuid import uuid4

        repo = ProjectNotificationRepository(self._db)
        row = repo.get(ctx, notification_id)
        if row is None:
            raise NotFoundException("Follow-up not found")
        payload = row.payload_json if isinstance(row.payload_json, dict) else {}
        if payload.get("kind") != "site_stage_follow_up":
            raise NotFoundException("Follow-up not found")

        employee_id = self._assignment.resolve_employee_id(ctx)
        if employee_id is None:
            raise ForbiddenException("Employee profile required to reply")
        recipient_id = row.recipient_employee_id
        if recipient_id is None or UUID(str(recipient_id)) != UUID(str(employee_id)):
            raise ForbiddenException("Only the assigned stage owner can reply")

        text = body.strip()
        if not text:
            raise InvalidSiteInstallationState("Reply cannot be empty")

        now = datetime.now(timezone.utc)
        replies = list(payload.get("replies") or [])
        replies.append(
            {
                "id": str(uuid4()),
                "body": text,
                "created_at": now.isoformat(),
                "employee_id": str(employee_id),
            }
        )
        payload["replies"] = replies
        updated = repo.update(
            ctx,
            notification_id,
            payload_json=payload,
            delivery_status="read",
        )
        if updated is None:
            raise NotFoundException("Follow-up not found")

        project = self._projects.get(ctx, row.project_id)
        item = self._follow_up_item_dict(updated)
        item["project_id"] = row.project_id
        item["project_name"] = project.project_name if project else ""
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_project_notification",
            entity_id=row.id,
            operation="follow_up_reply",
            performed_by=ctx.user_id,
        )
        return item

    @staticmethod
    def _follow_up_replies(payload: dict) -> list[dict]:
        out: list[dict] = []
        for raw in payload.get("replies") or []:
            if not isinstance(raw, dict):
                continue
            body = str(raw.get("body") or "").strip()
            if not body:
                continue
            try:
                reply_id = UUID(str(raw.get("id")))
                employee_id = UUID(str(raw.get("employee_id")))
            except (TypeError, ValueError):
                continue
            created_raw = raw.get("created_at")
            if isinstance(created_raw, datetime):
                created_at = created_raw
            elif created_raw:
                try:
                    created_at = datetime.fromisoformat(str(created_raw).replace("Z", "+00:00"))
                except ValueError:
                    created_at = datetime.now(timezone.utc)
            else:
                created_at = datetime.now(timezone.utc)
            out.append(
                {
                    "id": reply_id,
                    "body": body,
                    "created_at": created_at,
                    "employee_id": employee_id,
                }
            )
        return out

    @classmethod
    def _follow_up_item_dict(cls, row) -> dict:
        payload = row.payload_json if isinstance(row.payload_json, dict) else {}
        replies = cls._follow_up_replies(payload)
        latest = replies[-1] if replies else None
        return {
            "id": row.id,
            "stage": str(payload.get("stage") or ""),
            "stage_label": str(payload.get("stage_label") or payload.get("stage") or ""),
            "recipient_employee_id": row.recipient_employee_id,
            "message": str(payload.get("message") or ""),
            "note": payload.get("note"),
            "site_name": payload.get("site_name"),
            "document_number": payload.get("document_number"),
            "delivery_status": row.delivery_status,
            "status": row.status,
            "created_at": row.created_at,
            "sent_at": row.sent_at,
            "replies": replies,
            "has_reply": bool(replies),
            "latest_reply": latest["body"] if latest else None,
            "latest_reply_at": latest["created_at"] if latest else None,
        }

    def list_my_jobs(self, ctx: TenantContext, *, completed: bool = False) -> list[dict]:
        """Delivery steps assigned to the signed-in employee - active or completed."""
        if ctx.user_id is None:
            return []

        from sqlalchemy import select

        from modules.foundation.models.security import SecUser
        from modules.foundation.service.user_employee_link_service import UserEmployeeLinkService

        user = self._db.scalar(
            select(SecUser).where(
                SecUser.id == ctx.user_id,
                SecUser.tenant_id == ctx.tenant_id,
                SecUser.is_deleted.is_(False),
            )
        )
        if user is None:
            return []

        linker = UserEmployeeLinkService(self._db)
        employee = linker.find_employee_for_user(ctx, user)
        if employee is None:
            employee = linker.ensure_employee_for_user(ctx, user)
        if employee is None:
            return []

        employee_id = employee.id
        cid = self._scope.resolve_list_company_id(ctx, None)
        sites = self.list(ctx, cid)
        jobs: list[dict] = []

        stage_form_segments = {
            SiteWorkflowStage.ASSIGNMENT.value: "assign",
            SiteWorkflowStage.SURVEY.value: "survey",
            SiteWorkflowStage.SCM.value: "scm",
            SiteWorkflowStage.ONSITE_DELIVERY.value: "onsite-delivery",
            SiteWorkflowStage.MATERIAL_HANDOVER.value: "material-handover",
            SiteWorkflowStage.ONSITE.value: "onsite-delivery",
            SiteWorkflowStage.INSTALLATION.value: "installation",
            SiteWorkflowStage.ACCEPTANCE.value: "acceptance",
        }

        stage_rank = {s: i for i, s in enumerate(engine.STAGE_ORDER)}

        for site in sites:
            if site.status == SiteInstallationStatus.CANCELLED.value:
                continue
            if not completed:
                if site.workflow_stage == SiteWorkflowStage.COMPLETED.value:
                    continue
                if site.status == SiteInstallationStatus.COMPLETED.value:
                    continue

            project = self._projects.get(ctx, site.project_id)
            if project is None:
                continue

            current_stage = site.workflow_stage

            if self._module_admin.is_admin(ctx) and current_stage in {
                SiteWorkflowStage.INTAKE.value,
                SiteWorkflowStage.ASSIGNMENT.value,
            }:
                assigned_stage = SiteWorkflowStage.ASSIGNMENT.value
                row = self._my_job_row(
                    site,
                    project,
                    assigned_stage,
                    current_stage,
                    stage_form_segments,
                )
                if self._my_job_matches_completed_filter(row["work_status"], completed):
                    jobs.append(row)

            # Module admins can pick up Onsite Delivery even when not the PM assignee
            if self._module_admin.is_admin(ctx) and current_stage in {
                SiteWorkflowStage.ONSITE_DELIVERY.value,
                SiteWorkflowStage.ONSITE.value,
            }:
                row = self._my_job_row(
                    site,
                    project,
                    SiteWorkflowStage.ONSITE_DELIVERY.value,
                    current_stage,
                    stage_form_segments,
                )
                if self._my_job_matches_completed_filter(row["work_status"], completed):
                    jobs.append(row)

            for assigned_stage, field in engine.STAGE_ASSIGNEE_FIELDS.items():
                if assigned_stage == SiteWorkflowStage.ONSITE.value:
                    continue  # prefer split stages for My Jobs
                assignee_id = getattr(site, field, None)
                if assignee_id is None and assigned_stage == SiteWorkflowStage.ONSITE_DELIVERY.value:
                    assignee_id = getattr(site, "onsite_assignee_employee_id", None)
                if assignee_id != employee_id:
                    continue
                # Avoid duplicate admin onsite-delivery row
                if (
                    self._module_admin.is_admin(ctx)
                    and assigned_stage == SiteWorkflowStage.ONSITE_DELIVERY.value
                    and current_stage
                    in {
                        SiteWorkflowStage.ONSITE_DELIVERY.value,
                        SiteWorkflowStage.ONSITE.value,
                    }
                ):
                    continue
                row = self._my_job_row(
                    site,
                    project,
                    assigned_stage,
                    current_stage,
                    stage_form_segments,
                )
                if self._my_job_matches_completed_filter(row["work_status"], completed):
                    jobs.append(row)

        jobs.sort(
            key=lambda row: (
                row["document_number"],
                stage_rank.get(row["assigned_stage"], 99),
            )
        )
        return jobs

    @staticmethod
    def _my_job_matches_completed_filter(work_status: str, completed: bool) -> bool:
        if work_status == "skipped":
            return False
        if completed:
            return work_status == "done"
        return work_status != "done"

    @staticmethod
    def _my_job_row(
        site: PrjSiteInstallation,
        project: PrjProject,
        assigned_stage: str,
        current_stage: str,
        stage_form_segments: dict[str, str],
    ) -> dict:
        segment = stage_form_segments.get(assigned_stage, "")
        form_path = (
            f"/projects/projects/{site.project_id}/{segment}"
            if segment
            else f"/projects/projects/{site.project_id}"
        )
        work_status = engine.assignee_work_status(site, assigned_stage, current_stage)
        return {
            "site_installation_id": site.id,
            "project_id": site.project_id,
            "project_name": project.project_name,
            "document_number": site.document_number,
            "site_name": site.site_name,
            "assigned_stage": assigned_stage,
            "workflow_stage": current_stage,
            "stage_label": engine.STAGE_LABELS.get(assigned_stage, assigned_stage),
            "delivery_type": site.delivery_type,
            "form_path": form_path,
            "work_status": work_status,
            "can_open_form": engine.can_open_stage_form(
                site, assigned_stage, current_stage
            ),
            "created_at": getattr(site, "created_at", None) or getattr(project, "created_at", None),
        }

    def _sync_phase_status(
        self, ctx: TenantContext, project_id: UUID, new_stage: str
    ) -> None:
        from modules.project.service.engines.site_installation_template import (
            SITE_INSTALLATION_WBS,
        )

        code_by_stage = {p.stage: p.code for p in SITE_INSTALLATION_WBS}
        target_code = code_by_stage.get(new_stage)
        project = self._projects.get(ctx, project_id)
        if project is None:
            return
        phases = [
            p
            for p in self._phases.list_rows(ctx, project.company_id)
            if p.project_id == project_id
        ]
        for phase in phases:
            if phase.phase_code == target_code:
                self._phases.update(
                    ctx, phase.id, status=ProjectPhaseStatus.ACTIVE.value
                )
            elif (
                phase.status == ProjectPhaseStatus.ACTIVE.value
                and phase.phase_code != target_code
                and new_stage != SiteWorkflowStage.COMPLETED.value
            ):
                self._phases.update(
                    ctx, phase.id, status=ProjectPhaseStatus.COMPLETED.value
                )
            elif new_stage == SiteWorkflowStage.COMPLETED.value:
                if phase.status != ProjectPhaseStatus.CANCELLED.value:
                    self._phases.update(
                        ctx, phase.id, status=ProjectPhaseStatus.COMPLETED.value
                    )
                # mark milestones achieved
                milestones = [
                    m
                    for m in self._milestones.list_rows(ctx, project.company_id)
                    if m.project_id == project_id and m.phase_id == phase.id
                ]
                for ms in milestones:
                    if ms.status == "planned":
                        self._milestones.update(ctx, ms.id, status="achieved")
