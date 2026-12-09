"""Notification repository."""

from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from modules.foundation.domain.entities import NotificationTemplateEntity
from modules.foundation.models.notification import NtfDelivery, NtfEvent, NtfTemplate
from modules.foundation.repository.base import TenantScopedRepository, utcnow

DIRECT_EMAIL_TEMPLATE_CODE = "EMAIL_DIRECT"


class NotificationRepository(TenantScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def _sender_labels_for_events(
        self,
        tenant_id: UUID,
        *,
        audit_fallback_event_ids: list[UUID],
        known_user_ids: list[UUID],
    ) -> tuple[dict[str, str], dict[str, UUID]]:
        """Resolve display names for mail senders.

        Falls back to audit ``ntf_event`` create ``performed_by`` for older mails
        that predate ``sent_by_*`` payload fields.
        """
        from modules.foundation.models.audit import AuditLog
        from modules.foundation.models.security import SecUser

        sender_by_event: dict[str, UUID] = {}
        user_ids: list[UUID] = list(known_user_ids)

        if audit_fallback_event_ids:
            audit_rows = list(
                self.db.scalars(
                    select(AuditLog)
                    .where(
                        AuditLog.tenant_id == tenant_id,
                        AuditLog.entity_name == "ntf_event",
                        AuditLog.operation == "create",
                        AuditLog.entity_id.in_(list(dict.fromkeys(audit_fallback_event_ids))),
                        AuditLog.performed_by.is_not(None),
                    )
                    .order_by(AuditLog.performed_at.desc())
                ).all()
            )
            for row in audit_rows:
                key = str(row.entity_id)
                if key in sender_by_event or row.performed_by is None:
                    continue
                sender_by_event[key] = row.performed_by
                user_ids.append(row.performed_by)

        names: dict[str, str] = {}
        uniq_users = list(dict.fromkeys(user_ids))
        if uniq_users:
            for user in self.db.scalars(
                select(SecUser).where(
                    SecUser.tenant_id == tenant_id,
                    SecUser.id.in_(uniq_users),
                    SecUser.is_deleted.is_(False),
                )
            ).all():
                label = (user.display_name or user.email or "").strip()
                if label:
                    names[str(user.id)] = label
        return names, sender_by_event

    def list_templates(
        self, tenant_id: UUID, *, channel: str | None = None
    ) -> list[NotificationTemplateEntity]:
        stmt = select(NtfTemplate).where(
            NtfTemplate.tenant_id == tenant_id,
            NtfTemplate.is_deleted.is_(False),
        )
        if channel:
            stmt = stmt.where(NtfTemplate.channel == channel)
        stmt = stmt.order_by(NtfTemplate.template_code.asc())
        return [self._tpl_to_entity(r) for r in self.db.scalars(stmt).all()]

    def create_template(
        self,
        *,
        tenant_id: UUID,
        template_code: str,
        template_name: str,
        channel: str,
        body_template: str,
        subject_template: str | None = None,
        created_by: UUID | None = None,
    ) -> NotificationTemplateEntity:
        row = NtfTemplate(
            id=uuid4(),
            tenant_id=tenant_id,
            template_code=template_code,
            template_name=template_name,
            channel=channel,
            body_template=body_template,
            subject_template=subject_template,
            created_by=created_by,
            updated_by=created_by,
        )
        self.db.add(row)
        self.db.flush()
        return self._tpl_to_entity(row)

    def ensure_direct_email_template(
        self, *, tenant_id: UUID, created_by: UUID | None = None
    ) -> NtfTemplate:
        stmt = select(NtfTemplate).where(
            NtfTemplate.tenant_id == tenant_id,
            NtfTemplate.template_code == DIRECT_EMAIL_TEMPLATE_CODE,
            NtfTemplate.channel == "email",
            NtfTemplate.is_deleted.is_(False),
        )
        existing = self.db.scalars(stmt).first()
        if existing is not None:
            return existing
        row = NtfTemplate(
            id=uuid4(),
            tenant_id=tenant_id,
            template_code=DIRECT_EMAIL_TEMPLATE_CODE,
            template_name="Direct compose email",
            channel="email",
            subject_template="{{_subject}}",
            body_template="{{_body}}",
            created_by=created_by,
            updated_by=created_by,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def create_event(
        self,
        *,
        tenant_id: UUID,
        template_id: UUID,
        event_type: str,
        recipient_user_id: UUID | None,
        recipient_address: str | None,
        payload_json: dict | None,
    ) -> NtfEvent:
        row = NtfEvent(
            id=uuid4(),
            tenant_id=tenant_id,
            template_id=template_id,
            event_type=event_type,
            recipient_user_id=recipient_user_id,
            recipient_address=recipient_address,
            payload_json=payload_json,
            status="queued",
            created_at=utcnow(),
        )
        self.db.add(row)
        self.db.flush()
        return row

    def create_delivery(self, *, tenant_id: UUID, event_id: UUID, channel: str) -> NtfDelivery:
        row = NtfDelivery(
            id=uuid4(),
            tenant_id=tenant_id,
            event_id=event_id,
            channel=channel,
            attempt_no=1,
            status="pending",
        )
        self.db.add(row)
        self.db.flush()
        return row

    def list_events(self, tenant_id: UUID, *, limit: int = 100) -> list[dict]:
        stmt = (
            select(NtfEvent)
            .where(NtfEvent.tenant_id == tenant_id)
            .order_by(NtfEvent.created_at.desc())
            .limit(limit)
        )
        rows = list(self.db.scalars(stmt).all())
        return [
            {
                "id": str(e.id),
                "template_id": str(e.template_id),
                "event_type": e.event_type,
                "recipient_address": e.recipient_address,
                "recipient_user_id": str(e.recipient_user_id) if e.recipient_user_id else None,
                "status": e.status,
                "created_at": e.created_at.isoformat() if e.created_at else None,
                "payload_json": e.payload_json,
            }
            for e in rows
        ]

    def list_events_for_recipient(
        self,
        tenant_id: UUID,
        recipient_user_id: UUID,
        *,
        event_type_prefix: str | None = None,
        limit: int = 30,
    ) -> list[dict]:
        stmt = (
            select(NtfEvent)
            .where(
                NtfEvent.tenant_id == tenant_id,
                NtfEvent.recipient_user_id == recipient_user_id,
            )
            .order_by(NtfEvent.created_at.desc())
            .limit(limit)
        )
        if event_type_prefix:
            stmt = stmt.where(NtfEvent.event_type.like(f"{event_type_prefix}%"))
        rows = list(self.db.scalars(stmt).all())
        return [
            {
                "id": str(e.id),
                "event_type": e.event_type,
                "status": e.status,
                "created_at": e.created_at.isoformat() if e.created_at else None,
                "read_at": e.read_at.isoformat() if e.read_at else None,
                "payload_json": e.payload_json,
            }
            for e in rows
        ]

    def list_deliveries(self, tenant_id: UUID, *, limit: int = 100) -> list[dict]:
        stmt = (
            select(NtfDelivery)
            .options(joinedload(NtfDelivery.event))
            .outerjoin(NtfEvent, NtfEvent.id == NtfDelivery.event_id)
            .where(NtfDelivery.tenant_id == tenant_id)
            .order_by(
                func.coalesce(NtfDelivery.delivered_at, NtfEvent.created_at).desc().nullslast(),
                NtfDelivery.id.desc(),
            )
            .limit(limit)
        )
        rows = list(self.db.scalars(stmt).unique().all())
        result: list[dict] = []
        for d in rows:
            event = d.event
            payload = (event.payload_json or {}) if event else {}
            subject = payload.get("_subject") or payload.get("subject")
            if isinstance(subject, str):
                subject = subject.strip() or None
            else:
                subject = None
            occurred = d.delivered_at or (event.created_at if event else None)
            result.append(
                {
                    "id": str(d.id),
                    "event_id": str(d.event_id),
                    "channel": d.channel,
                    "attempt_no": d.attempt_no,
                    "status": d.status,
                    "provider_response": d.provider_response,
                    "delivered_at": d.delivered_at.isoformat() if d.delivered_at else None,
                    "occurred_at": occurred.isoformat() if occurred else None,
                    "event_type": event.event_type if event else None,
                    "recipient_address": event.recipient_address if event else None,
                    "event_status": event.status if event else None,
                    "created_at": event.created_at.isoformat()
                    if event and event.created_at
                    else None,
                    "subject": subject,
                }
            )
        return result

    def list_deliveries_for_order(
        self,
        tenant_id: UUID,
        *,
        order_id: UUID,
        event_type_prefix: str = "procurement.",
        limit: int = 100,
    ) -> list[dict]:
        """Deliveries whose event payload references this purchase order."""
        order_key = str(order_id)
        stmt = (
            select(NtfDelivery)
            .options(joinedload(NtfDelivery.event))
            .join(NtfEvent, NtfEvent.id == NtfDelivery.event_id)
            .where(
                NtfDelivery.tenant_id == tenant_id,
                NtfEvent.event_type.like(f"{event_type_prefix}%"),
                NtfEvent.payload_json.contains({"order_id": order_key}),
            )
            .order_by(NtfDelivery.id.desc())
            .limit(limit)
        )
        rows = list(self.db.scalars(stmt).unique().all())
        known_user_ids: list[UUID] = []
        audit_fallback_event_ids: list[UUID] = []
        for d in rows:
            event = d.event
            payload = event.payload_json if event and isinstance(event.payload_json, dict) else {}
            raw_sender = payload.get("sent_by_user_id")
            if raw_sender:
                try:
                    known_user_ids.append(UUID(str(raw_sender)))
                    continue
                except (TypeError, ValueError):
                    pass
            if not (payload.get("sent_by_name") or "").strip():
                audit_fallback_event_ids.append(d.event_id)
        sender_names, sender_by_event = self._sender_labels_for_events(
            tenant_id,
            audit_fallback_event_ids=audit_fallback_event_ids,
            known_user_ids=known_user_ids,
        )
        result: list[dict] = []
        for d in rows:
            event = d.event
            payload = event.payload_json if event and isinstance(event.payload_json, dict) else {}
            sent_by_user_id = payload.get("sent_by_user_id")
            sent_by_name = (payload.get("sent_by_name") or "").strip() or None
            if not sent_by_user_id:
                audit_sender = sender_by_event.get(str(d.event_id))
                if audit_sender is not None:
                    sent_by_user_id = str(audit_sender)
            if not sent_by_name and sent_by_user_id:
                sent_by_name = sender_names.get(str(sent_by_user_id))
            result.append(
                {
                    "id": str(d.id),
                    "event_id": str(d.event_id),
                    "channel": d.channel,
                    "attempt_no": d.attempt_no,
                    "status": d.status,
                    "provider_response": d.provider_response,
                    "delivered_at": d.delivered_at.isoformat() if d.delivered_at else None,
                    "event_type": event.event_type if event else None,
                    "recipient_address": event.recipient_address if event else None,
                    "event_status": event.status if event else None,
                    "created_at": event.created_at.isoformat()
                    if event and event.created_at
                    else None,
                    "subject": payload.get("_subject"),
                    "order_id": payload.get("order_id"),
                    "company_po_number": payload.get("company_po_number"),
                    "kind": payload.get("kind"),
                    "sent_by_user_id": sent_by_user_id,
                    "sent_by_name": sent_by_name,
                }
            )
        return result

    def list_scm_deliveries(
        self,
        tenant_id: UUID,
        *,
        event_types: list[str] | None = None,
        limit: int = 100,
    ) -> list[dict]:
        """Recent SCM / delivery correspondence across all orders.

        Includes every ``procurement.*`` mail kind (PO to vendor, order processed,
        acknowledgement, ETD chase, delivery date, dispatch), not only the three
        reminder types — otherwise the Mails page looks like “failed only”.
        """
        type_filter = (
            NtfEvent.event_type.in_(event_types)
            if event_types
            else NtfEvent.event_type.like("procurement.%")
        )
        stmt = (
            select(NtfDelivery)
            .options(joinedload(NtfDelivery.event))
            .join(NtfEvent, NtfEvent.id == NtfDelivery.event_id)
            .where(
                NtfDelivery.tenant_id == tenant_id,
                type_filter,
            )
            .order_by(NtfDelivery.id.desc())
            .limit(limit)
        )
        rows = list(self.db.scalars(stmt).unique().all())
        order_ids: list[UUID] = []
        for d in rows:
            event = d.event
            payload = event.payload_json if event and isinstance(event.payload_json, dict) else {}
            raw_oid = payload.get("order_id")
            if not raw_oid:
                continue
            try:
                order_ids.append(UUID(str(raw_oid)))
            except (TypeError, ValueError):
                continue
        po_by_order: dict[str, str] = {}
        if order_ids:
            from modules.procurement.models.order import ProcOrderHeader

            uniq = list(dict.fromkeys(order_ids))
            for order in self.db.scalars(
                select(ProcOrderHeader).where(
                    ProcOrderHeader.tenant_id == tenant_id,
                    ProcOrderHeader.id.in_(uniq),
                    ProcOrderHeader.is_deleted.is_(False),
                )
            ).all():
                po = (order.company_po_number or order.document_number or "").strip()
                if po:
                    po_by_order[str(order.id)] = po

        known_user_ids: list[UUID] = []
        audit_fallback_event_ids: list[UUID] = []
        for d in rows:
            event = d.event
            payload = event.payload_json if event and isinstance(event.payload_json, dict) else {}
            raw_sender = payload.get("sent_by_user_id")
            if raw_sender:
                try:
                    known_user_ids.append(UUID(str(raw_sender)))
                    continue
                except (TypeError, ValueError):
                    pass
            if not (payload.get("sent_by_name") or "").strip():
                audit_fallback_event_ids.append(d.event_id)
        sender_names, sender_by_event = self._sender_labels_for_events(
            tenant_id,
            audit_fallback_event_ids=audit_fallback_event_ids,
            known_user_ids=known_user_ids,
        )

        result: list[dict] = []
        for d in rows:
            event = d.event
            payload = event.payload_json if event and isinstance(event.payload_json, dict) else {}
            order_id = payload.get("order_id")
            company_po = (payload.get("company_po_number") or "").strip() or None
            if not company_po and order_id:
                company_po = po_by_order.get(str(order_id))
            kind = payload.get("kind")
            if not kind and event and event.event_type:
                # procurement.order_processed -> order_processed
                prefix = "procurement."
                kind = (
                    event.event_type[len(prefix) :]
                    if event.event_type.startswith(prefix)
                    else event.event_type
                )
            sent_by_user_id = payload.get("sent_by_user_id")
            sent_by_name = (payload.get("sent_by_name") or "").strip() or None
            if not sent_by_user_id:
                audit_sender = sender_by_event.get(str(d.event_id))
                if audit_sender is not None:
                    sent_by_user_id = str(audit_sender)
            if not sent_by_name and sent_by_user_id:
                sent_by_name = sender_names.get(str(sent_by_user_id))
            result.append(
                {
                    "id": str(d.id),
                    "event_id": str(d.event_id),
                    "channel": d.channel,
                    "attempt_no": d.attempt_no,
                    "status": d.status,
                    "provider_response": d.provider_response,
                    "delivered_at": d.delivered_at.isoformat() if d.delivered_at else None,
                    "event_type": event.event_type if event else None,
                    "recipient_address": event.recipient_address if event else None,
                    "event_status": event.status if event else None,
                    "created_at": event.created_at.isoformat()
                    if event and event.created_at
                    else None,
                    "subject": payload.get("_subject"),
                    "order_id": order_id,
                    "company_po_number": company_po,
                    "kind": kind,
                    "sent_by_user_id": sent_by_user_id,
                    "sent_by_name": sent_by_name,
                }
            )
        return result

    def get_template_by_code(
        self, tenant_id: UUID, *, template_code: str, channel: str = "email"
    ) -> NtfTemplate | None:
        stmt = select(NtfTemplate).where(
            NtfTemplate.tenant_id == tenant_id,
            NtfTemplate.template_code == template_code,
            NtfTemplate.channel == channel,
            NtfTemplate.is_deleted.is_(False),
        )
        return self.db.scalars(stmt).first()

    def upsert_template(
        self,
        *,
        tenant_id: UUID,
        template_code: str,
        template_name: str,
        channel: str,
        body_template: str,
        subject_template: str | None = None,
        updated_by: UUID | None = None,
    ) -> NotificationTemplateEntity:
        existing = self.get_template_by_code(
            tenant_id, template_code=template_code, channel=channel
        )
        if existing is None:
            return self.create_template(
                tenant_id=tenant_id,
                template_code=template_code,
                template_name=template_name,
                channel=channel,
                body_template=body_template,
                subject_template=subject_template,
                created_by=updated_by,
            )
        existing.template_name = template_name
        existing.body_template = body_template
        existing.subject_template = subject_template
        existing.updated_by = updated_by
        existing.is_active = True
        self.db.flush()
        return self._tpl_to_entity(existing)

    def list_inbox(self, *, tenant_id: UUID, user_id: UUID, limit: int = 50) -> list[NtfEvent]:
        stmt = (
            select(NtfEvent)
            .where(
                NtfEvent.tenant_id == tenant_id,
                NtfEvent.recipient_user_id == user_id,
            )
            .order_by(NtfEvent.created_at.desc())
            .limit(limit)
        )
        return list(self.db.scalars(stmt).all())

    def unread_count(self, *, tenant_id: UUID, user_id: UUID) -> int:
        count = self.db.scalar(
            select(func.count())
            .select_from(NtfEvent)
            .where(
                NtfEvent.tenant_id == tenant_id,
                NtfEvent.recipient_user_id == user_id,
                NtfEvent.read_at.is_(None),
                NtfEvent.status != "read",
            )
        )
        return int(count or 0)

    def get_inbox_event(self, *, tenant_id: UUID, user_id: UUID, event_id: UUID) -> NtfEvent | None:
        stmt = select(NtfEvent).where(
            NtfEvent.id == event_id,
            NtfEvent.tenant_id == tenant_id,
            NtfEvent.recipient_user_id == user_id,
        )
        return self.db.scalar(stmt)

    def list_unread(self, *, tenant_id: UUID, user_id: UUID) -> list[NtfEvent]:
        stmt = select(NtfEvent).where(
            NtfEvent.tenant_id == tenant_id,
            NtfEvent.recipient_user_id == user_id,
            NtfEvent.read_at.is_(None),
            NtfEvent.status != "read",
        )
        return list(self.db.scalars(stmt).all())

    def find_unread_digest(
        self,
        *,
        tenant_id: UUID,
        user_id: UUID,
        event_type: str,
        digest_key: str,
    ) -> NtfEvent | None:
        stmt = (
            select(NtfEvent)
            .where(
                NtfEvent.tenant_id == tenant_id,
                NtfEvent.recipient_user_id == user_id,
                NtfEvent.event_type == event_type,
                NtfEvent.read_at.is_(None),
                NtfEvent.status != "read",
                NtfEvent.payload_json.contains({"digest_key": digest_key}),
            )
            .order_by(NtfEvent.created_at.desc())
            .limit(1)
        )
        return self.db.scalar(stmt)

    def find_digest(
        self,
        *,
        tenant_id: UUID,
        user_id: UUID,
        event_type: str,
        digest_key: str,
    ) -> NtfEvent | None:
        """Any prior event with this digest (read or unread) — for one-shot periodic reminders."""
        stmt = (
            select(NtfEvent)
            .where(
                NtfEvent.tenant_id == tenant_id,
                NtfEvent.recipient_user_id == user_id,
                NtfEvent.event_type == event_type,
                NtfEvent.payload_json.contains({"digest_key": digest_key}),
            )
            .order_by(NtfEvent.created_at.desc())
            .limit(1)
        )
        return self.db.scalar(stmt)

    @staticmethod
    def _tpl_to_entity(row: NtfTemplate) -> NotificationTemplateEntity:
        return NotificationTemplateEntity(
            id=row.id,
            tenant_id=row.tenant_id,
            template_code=row.template_code,
            template_name=row.template_name,
            channel=row.channel,
            body_template=row.body_template,
            locale=row.locale,
            subject_template=row.subject_template,
            is_active=row.is_active,
        )
