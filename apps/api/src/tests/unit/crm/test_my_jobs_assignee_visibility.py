"""Assigned My Jobs must stay visible for every assignee (no collapse wipe)."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.approval_task_service import ApprovalTaskService


def _task(
    *,
    assigned,
    entity_id,
    action: str = "provide_sow_attachment",
    role: str | None = None,
    created_at: datetime | None = None,
    status: str = "pending",
):
    return SimpleNamespace(
        id=uuid4(),
        status=status,
        entity_type="lead",
        entity_id=entity_id,
        action=action,
        sub_entity_id=None,
        assigned_user_id=assigned,
        assigned_role=role,
        created_at=created_at or datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc),
        title="Attach SOW - Network Work",
    )


def test_unique_prefers_caller_assignment_over_admin_copy():
    svc = ApprovalTaskService
    entity = uuid4()
    me = uuid4()
    mine = _task(assigned=me, entity_id=entity, role=None)
    admin_copy = _task(assigned=uuid4(), entity_id=entity, role="admin_copy")
    kept = svc._unique_open_tasks([admin_copy, mine], preferred_user_id=me)
    assert len(kept) == 1
    assert kept[0].id == mine.id


def test_ensure_own_assignments_readds_dropped_assignee_row():
    svc = ApprovalTaskService
    entity = uuid4()
    me = uuid4()
    other = uuid4()
    mine = _task(assigned=me, entity_id=entity)
    other_row = _task(assigned=other, entity_id=entity)
    # Collapse kept only the other assignee
    collapsed = [other_row]
    restored = svc._ensure_own_assignments_visible(
        collapsed, source=[mine, other_row], user_id=me
    )
    ids = {row.id for row in restored}
    assert mine.id in ids
    assert other_row.id in ids


def test_ensure_skips_admin_copy_and_non_pending():
    svc = ApprovalTaskService
    me = uuid4()
    entity = uuid4()
    admin_copy = _task(assigned=me, entity_id=entity, role="admin_copy")
    done = _task(assigned=me, entity_id=uuid4(), status="approved")
    restored = svc._ensure_own_assignments_visible(
        [], source=[admin_copy, done], user_id=me
    )
    assert restored == []
