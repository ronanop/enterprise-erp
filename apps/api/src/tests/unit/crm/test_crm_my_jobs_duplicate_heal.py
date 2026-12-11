"""Duplicate pending My Jobs for the same assignee must collapse on list."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.approval_task_service import ApprovalTaskService


class _Db:
    def __init__(self) -> None:
        self.flushed = False

    def flush(self) -> None:
        self.flushed = True


def _task(*, created_at: datetime, assigned: object, entity_id: object, action: str = "approve"):
    return SimpleNamespace(
        id=uuid4(),
        status="pending",
        entity_type="ovf",
        entity_id=entity_id,
        action=action,
        sub_entity_id=None,
        assigned_user_id=assigned,
        created_at=created_at,
        updated_at=None,
        updated_by=None,
    )


def test_heal_keeps_newest_cancels_older_duplicate_for_same_assignee():
    svc = ApprovalTaskService.__new__(ApprovalTaskService)
    svc._db = _Db()
    entity = uuid4()
    user = uuid4()
    older = _task(
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        assigned=user,
        entity_id=entity,
    )
    newer = _task(
        created_at=datetime(2026, 2, 1, tzinfo=timezone.utc),
        assigned=user,
        entity_id=entity,
    )
    other = _task(
        created_at=datetime(2026, 2, 1, tzinfo=timezone.utc),
        assigned=uuid4(),
        entity_id=entity,
    )
    ctx = SimpleNamespace(user_id=uuid4())
    kept = svc._heal_duplicate_assignee_tasks(ctx, [older, newer, other])
    assert {row.id for row in kept} == {newer.id, other.id}
    assert older.status == "cancelled"
    assert newer.status == "pending"
    assert svc._db.flushed is True


def test_heal_noop_when_no_duplicates():
    svc = ApprovalTaskService.__new__(ApprovalTaskService)
    svc._db = _Db()
    row = _task(
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        assigned=uuid4(),
        entity_id=uuid4(),
    )
    ctx = SimpleNamespace(user_id=uuid4())
    kept = svc._heal_duplicate_assignee_tasks(ctx, [row])
    assert kept == [row]
    assert svc._db.flushed is False
