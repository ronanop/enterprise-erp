"""Procurement purchase order repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from modules.foundation.domain.value_objects import TenantContext
from modules.platform.optimistic import assert_version, bump_version
from modules.procurement.models.order import ProcOrderHeader, ProcOrderLine
from modules.procurement.repository.base import ProcScopedRepository, utcnow


class OrderRepository(ProcScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def list_orders(self, ctx: TenantContext, company_id: UUID | None) -> list[ProcOrderHeader]:
        stmt = select(ProcOrderHeader).where(ProcOrderHeader.is_deleted.is_(False))
        stmt = self.apply_optional_company_filter(stmt, ProcOrderHeader, company_id)
        stmt = self.apply_proc_filter(stmt, ProcOrderHeader, ctx, branch_scoped=True)
        return list(
            self.db.scalars(
                stmt.order_by(
                    ProcOrderHeader.created_at.desc(),
                    ProcOrderHeader.id.desc(),
                )
            ).all()
        )

    def list_orders_with_lines(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        offset: int | None = None,
        limit: int | None = None,
    ) -> list[ProcOrderHeader]:
        stmt = (
            select(ProcOrderHeader)
            .options(selectinload(ProcOrderHeader.lines))
            .where(ProcOrderHeader.is_deleted.is_(False))
        )
        stmt = self.apply_optional_company_filter(stmt, ProcOrderHeader, company_id)
        stmt = self.apply_proc_filter(stmt, ProcOrderHeader, ctx, branch_scoped=True)
        stmt = stmt.order_by(
            ProcOrderHeader.created_at.desc(),
            ProcOrderHeader.id.desc(),
        )
        # DB-level paging: only the requested page (and its lines) is loaded/serialised.
        if offset is not None:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def list_by_source(
        self,
        ctx: TenantContext,
        *,
        source_module: str,
        source_document_type: str,
        source_document_id: UUID,
    ) -> list[ProcOrderHeader]:
        from sqlalchemy import or_

        stmt = (
            select(ProcOrderHeader)
            .options(selectinload(ProcOrderHeader.lines))
            .where(
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(False),
                ProcOrderHeader.source_module == source_module,
                ProcOrderHeader.source_document_type == source_document_type,
                or_(
                    ProcOrderHeader.source_document_id == source_document_id,
                    # Combined POs also appear on every OVF whose lines were merged in.
                    ProcOrderHeader.linked_ovf_ids.contains([source_document_id]),
                ),
            )
            .order_by(ProcOrderHeader.created_at.desc())
        )
        return list(self.db.scalars(stmt).all())

    def list_by_source_ids(
        self,
        ctx: TenantContext,
        *,
        source_module: str,
        source_document_type: str,
        source_document_ids: list[UUID],
    ) -> list[ProcOrderHeader]:
        if not source_document_ids:
            return []
        from sqlalchemy import or_

        stmt = (
            select(ProcOrderHeader)
            .options(selectinload(ProcOrderHeader.lines))
            .where(
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(False),
                ProcOrderHeader.source_module == source_module,
                ProcOrderHeader.source_document_type == source_document_type,
                or_(
                    ProcOrderHeader.source_document_id.in_(source_document_ids),
                    ProcOrderHeader.linked_ovf_ids.overlap(source_document_ids),
                ),
            )
            .order_by(ProcOrderHeader.created_at.desc())
        )
        return list(self.db.scalars(stmt).all())

    def find_by_source(
        self,
        ctx: TenantContext,
        *,
        source_module: str,
        source_document_type: str,
        source_document_id: UUID,
    ) -> ProcOrderHeader | None:
        rows = self.list_by_source(
            ctx,
            source_module=source_module,
            source_document_type=source_document_type,
            source_document_id=source_document_id,
        )
        if not rows:
            return None
        # Prefer an active PO; cancelled ones remain only if nothing else exists (Hold).
        for row in rows:
            if row.status != "cancelled":
                return row
        return rows[0]

    def get_order(self, ctx: TenantContext, order_id: UUID) -> ProcOrderHeader | None:
        stmt = (
            select(ProcOrderHeader)
            .options(selectinload(ProcOrderHeader.lines))
            .where(
                ProcOrderHeader.id == order_id,
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(False),
            )
        )
        return self.db.scalar(stmt)

    def get_order_for_update(self, ctx: TenantContext, order_id: UUID) -> ProcOrderHeader | None:
        stmt = (
            select(ProcOrderHeader)
            .options(selectinload(ProcOrderHeader.lines))
            .where(
                ProcOrderHeader.id == order_id,
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(False),
            )
            .with_for_update()
        )
        return self.db.scalar(stmt)

    def create_order(
        self, ctx: TenantContext, *, company_id: UUID, branch_id: UUID, **fields: object
    ) -> ProcOrderHeader:
        row = ProcOrderHeader(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=company_id,
            branch_id=branch_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update_order(
        self, ctx: TenantContext, order_id: UUID, **fields: object
    ) -> ProcOrderHeader | None:
        row = self.get_order_for_update(ctx, order_id)
        if row is None:
            return None
        expected = fields.pop("expected_version", None)
        assert_version(row, expected if isinstance(expected, int) else None)
        for key, value in fields.items():
            if hasattr(row, key):
                setattr(row, key, value)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        bump_version(row)
        self.db.flush()
        return row

    def soft_delete_order(self, ctx: TenantContext, order_id: UUID) -> bool:
        row = self.get_order(ctx, order_id)
        if row is None:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        self.db.flush()
        return True

    def add_line(
        self, ctx: TenantContext, order: ProcOrderHeader, *, flush: bool = True, **fields: object
    ) -> ProcOrderLine:
        row = ProcOrderLine(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=order.company_id,
            branch_id=order.branch_id,
            order_header_id=order.id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        if flush:
            self.db.flush()
        # Keep in-memory collection in sync when it was already selectinloaded empty.
        if "lines" in order.__dict__:
            order.lines.append(row)
        return row

    def get_line(self, ctx: TenantContext, line_id: UUID) -> ProcOrderLine | None:
        stmt = select(ProcOrderLine).where(
            ProcOrderLine.id == line_id,
            ProcOrderLine.tenant_id == ctx.tenant_id,
            ProcOrderLine.is_deleted.is_(False),
        )
        return self.db.scalar(stmt)
