"""ESS Instagram-style Stories — tray, create, view, like, mentions, media."""

from __future__ import annotations

import base64
import binascii
import logging
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import AppException, ForbiddenException, NotFoundException
from modules.ess.schemas import (
    EssStoryCreate,
    EssStoryHighlightAddStory,
    EssStoryHighlightCreate,
    EssStoryHighlightItem,
    EssStoryItem,
    EssStoryMentionItem,
    EssStoryMentionSearchHit,
    EssStoryOverlay,
    EssStoryTrayAuthor,
    EssStoryViewerItem,
)
from modules.ess.story_storage import (
    MAX_VIDEO_SECONDS,
    load_story_media_download,
    save_story_media_bytes,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.ess_story import (
    HrEssStory,
    HrEssStoryHighlight,
    HrEssStoryHighlightItem,
    HrEssStoryLike,
    HrEssStoryMention,
    HrEssStoryView,
)
from modules.hr.repository.ess_story_repository import EssStoryRepository

logger = logging.getLogger(__name__)

STORY_TTL = timedelta(hours=24)
MAX_HIGHLIGHTS_PER_USER = 30
MAX_ITEMS_PER_HIGHLIGHT = 40


class EssStoryService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._stories = EssStoryRepository(db)

    def _author_map(self, employee_ids: set[UUID]) -> dict[UUID, tuple[str, str]]:
        out: dict[UUID, tuple[str, str]] = {}
        MasterEmployee = __import__(
            "modules.master_data.models.employee", fromlist=["MasterEmployee"]
        ).MasterEmployee
        for eid in employee_ids:
            row = self._db.get(MasterEmployee, eid)
            if row is None:
                continue
            name = f"{row.first_name} {row.last_name or ''}".strip()
            out[eid] = (name, row.employee_code)
        return out

    def _profile_photo_map(
        self, employee_ids: set[UUID]
    ) -> dict[UUID, datetime | None]:
        """iConnect+ social avatar timestamps (never attendance selfie)."""
        if not employee_ids:
            return {}
        from sqlalchemy import select

        from modules.hr.models.employee_profile import HrEmployeeProfile

        rows = self._db.scalars(
            select(HrEmployeeProfile).where(
                HrEmployeeProfile.employee_id.in_(tuple(employee_ids)),
                HrEmployeeProfile.is_deleted.is_(False),
                HrEmployeeProfile.social_photo_storage_uri.is_not(None),
            )
        ).all()
        return {
            row.employee_id: getattr(row, "social_photo_updated_at", None)
            for row in rows
            if getattr(row, "social_photo_storage_uri", None)
        }

    def _overlays(self, story: HrEssStory) -> list[EssStoryOverlay]:
        raw = story.overlays_json or []
        out: list[EssStoryOverlay] = []
        for item in raw:
            try:
                out.append(EssStoryOverlay.model_validate(item))
            except Exception:
                continue
        return out

    def _mentions(self, story_id: UUID) -> list[EssStoryMentionItem]:
        rows = self._stories.list_mentions(story_id)
        if not rows:
            return []
        MasterEmployee = __import__(
            "modules.master_data.models.employee", fromlist=["MasterEmployee"]
        ).MasterEmployee
        out: list[EssStoryMentionItem] = []
        for m in rows:
            emp = self._db.get(MasterEmployee, m.mentioned_employee_id)
            email = str(emp.email) if emp is not None else None
            out.append(
                EssStoryMentionItem(
                    employee_id=m.mentioned_employee_id,
                    display_name=m.display_name,
                    email=email,
                )
            )
        return out

    def _to_item(
        self,
        story: HrEssStory,
        *,
        authors: dict[UUID, tuple[str, str]],
        viewed: bool,
        liked: bool,
        view_count: int = 0,
    ) -> EssStoryItem:
        author_name, author_code = authors.get(story.author_employee_id, ("Employee", ""))
        return EssStoryItem(
            id=story.id,
            author_employee_id=story.author_employee_id,
            author_name=author_name,
            author_employee_code=author_code,
            media_type=story.media_type,
            content_type=story.content_type,
            caption=story.caption,
            overlays=self._overlays(story),
            mentions=self._mentions(story.id),
            width=story.width,
            height=story.height,
            duration_seconds=story.duration_seconds,
            published_at=story.published_at,
            expires_at=story.expires_at,
            viewed_by_me=viewed,
            liked_by_me=liked,
            like_count=int(story.like_count or 0),
            view_count=int(view_count or 0),
            url=f"/ess/stories/{story.id}/media/download",
        )

    def tray(self, ctx: TenantContext) -> list[EssStoryTrayAuthor]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        stories = self._stories.list_active_for_company(ctx, company_id=emp.company_id)
        if not stories:
            return []

        by_author: dict[UUID, list[HrEssStory]] = {}
        for s in stories:
            by_author.setdefault(s.author_employee_id, []).append(s)

        viewed = self._stories.viewed_story_ids(
            viewer_employee_id=emp.id,
            story_ids=[s.id for s in stories],
        )
        author_ids = set(by_author.keys())
        authors = self._author_map(author_ids)
        photos = self._profile_photo_map(author_ids)

        trays: list[EssStoryTrayAuthor] = []
        for author_id, items in by_author.items():
            name, code = authors.get(author_id, ("Employee", ""))
            unseen = any(s.id not in viewed for s in items)
            has_photo = author_id in photos
            trays.append(
                EssStoryTrayAuthor(
                    author_employee_id=author_id,
                    author_name=name,
                    author_employee_code=code,
                    is_me=author_id == emp.id,
                    has_unseen=unseen,
                    story_count=len(items),
                    latest_published_at=max(s.published_at for s in items),
                    has_profile_photo=has_photo,
                    profile_photo_url=(
                        f"/ess/employees/{author_id}/photo" if has_photo else None
                    ),
                    profile_photo_updated_at=photos.get(author_id),
                )
            )

        def sort_key(row: EssStoryTrayAuthor) -> tuple:
            return (
                0 if row.is_me else 1,
                0 if row.has_unseen else 1,
                -(row.latest_published_at.timestamp() if row.latest_published_at else 0),
            )

        trays.sort(key=sort_key)
        return trays

    def list_for_author(
        self, ctx: TenantContext, author_employee_id: UUID
    ) -> list[EssStoryItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        stories = self._stories.list_active_for_author(
            ctx, company_id=emp.company_id, author_employee_id=author_employee_id
        )
        story_ids = [s.id for s in stories]
        viewed = self._stories.viewed_story_ids(
            viewer_employee_id=emp.id, story_ids=story_ids
        )
        liked = self._stories.liked_story_ids(employee_id=emp.id, story_ids=story_ids)
        view_counts = (
            self._stories.count_viewers_map(story_ids=story_ids)
            if author_employee_id == emp.id
            else {}
        )
        authors = self._author_map({author_employee_id})
        return [
            self._to_item(
                s,
                authors=authors,
                viewed=s.id in viewed,
                liked=s.id in liked,
                view_count=view_counts.get(s.id, 0),
            )
            for s in stories
        ]

    def search_mentions(
        self, ctx: TenantContext, *, query: str
    ) -> list[EssStoryMentionSearchHit]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        rows = self._stories.search_colleagues(
            ctx, company_id=emp.company_id, query=query, limit=12
        )
        names = [
            f"{r.first_name} {r.last_name or ''}".strip().casefold() for r in rows
        ]
        dup_counts = Counter(names)
        hits: list[EssStoryMentionSearchHit] = []
        for r in rows:
            if r.id == emp.id:
                continue
            display = f"{r.first_name} {r.last_name or ''}".strip()
            hits.append(
                EssStoryMentionSearchHit(
                    employee_id=r.id,
                    display_name=display,
                    email=str(r.email or ""),
                    employee_code=r.employee_code,
                    name_is_duplicate=dup_counts[display.casefold()] > 1,
                )
            )
        return hits

    def create(self, ctx: TenantContext, body: EssStoryCreate) -> EssStoryItem:
        from modules.ess.service import EssService
        from modules.ess.social_bootstrap import ensure_ess_social_tables

        ensure_ess_social_tables(self._db)
        emp = EssService(self._db).resolve_employee(ctx)
        raw = self._decode_base64(body.content_base64)
        file_name = body.file_name or (
            "story.mp4" if body.media_type == "video" else "story.jpg"
        )
        width = body.width
        height = body.height
        if body.media_type == "video":
            duration = body.duration_seconds or 0
            if duration > MAX_VIDEO_SECONDS:
                raise AppException(
                    f"Story videos must be {MAX_VIDEO_SECONDS} seconds or shorter"
                )
            from modules.ess.media_compress import (
                STORY_VIDEO_CRF,
                STORY_VIDEO_MAX_SECONDS,
                STORY_VIDEO_MAX_WIDTH,
                compress_video_bytes,
            )

            # Short clips — compress inline so story downloads stay light.
            compressed_video = compress_video_bytes(
                raw,
                max_width=STORY_VIDEO_MAX_WIDTH,
                crf=STORY_VIDEO_CRF,
                max_seconds=STORY_VIDEO_MAX_SECONDS,
                timeout_sec=120,
            )
            if compressed_video is not None:
                raw = compressed_video
                file_name = f"{Path(file_name).stem}.mp4"
            uri, content_type, size = save_story_media_bytes(
                company_id=emp.company_id,
                employee_id=emp.id,
                file_name=file_name,
                raw=raw,
                media_kind="video",
            )
            if compressed_video is not None:
                content_type = "video/mp4"
        else:
            from modules.ess.media_compress import (
                STORY_IMAGE_JPEG_QUALITY,
                STORY_IMAGE_MAX_EDGE,
                compress_image_bytes,
            )

            compressed = compress_image_bytes(
                raw,
                file_name=file_name,
                max_edge=STORY_IMAGE_MAX_EDGE,
                jpeg_quality=STORY_IMAGE_JPEG_QUALITY,
            )
            raw = compressed.raw
            file_name = compressed.file_name
            if compressed.width > 0 and compressed.height > 0:
                width = compressed.width
                height = compressed.height
            uri, content_type, size = save_story_media_bytes(
                company_id=emp.company_id,
                employee_id=emp.id,
                file_name=file_name,
                raw=raw,
                media_kind="image",
            )
            if compressed.content_type.startswith("image/"):
                content_type = compressed.content_type

        now = datetime.now(timezone.utc)
        overlays_payload = [o.model_dump() for o in (body.overlays or [])]
        story = HrEssStory(
            tenant_id=ctx.tenant_id,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            author_employee_id=emp.id,
            media_type=body.media_type,
            file_name=file_name,
            content_type=content_type,
            storage_uri=uri,
            caption=(body.caption or "").strip() or None,
            overlays_json=overlays_payload or None,
            byte_size=size,
            width=width,
            height=height,
            duration_seconds=body.duration_seconds,
            like_count=0,
            status="active",
            published_at=now,
            expires_at=now + STORY_TTL,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._stories.add_story(story)

        mention_ids: set[UUID] = set()
        for m in body.mentions or []:
            if m.employee_id == emp.id or m.employee_id in mention_ids:
                continue
            mention_ids.add(m.employee_id)
            display = (m.display_name or "").strip() or "Colleague"
            self._stories.add_mention(
                HrEssStoryMention(
                    tenant_id=ctx.tenant_id,
                    company_id=emp.company_id,
                    branch_id=emp.branch_id,
                    story_id=story.id,
                    mentioned_employee_id=m.employee_id,
                    display_name=display[:200],
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
            self._notify_mention(
                ctx,
                author_name=f"{emp.first_name} {emp.last_name or ''}".strip(),
                story_id=story.id,
                mentioned_employee_id=m.employee_id,
            )

        authors = self._author_map({emp.id})
        author_name = authors.get(
            emp.id,
            (f"{emp.first_name} {emp.last_name or ''}".strip(), ""),
        )[0]
        self._enqueue_feed_broadcast(
            ctx,
            company_id=emp.company_id,
            kind="story",
            author_name=author_name,
            author_employee_id=emp.id,
            entity_id=story.id,
        )
        return self._to_item(story, authors=authors, viewed=False, liked=False)

    def toggle_like(self, ctx: TenantContext, story_id: UUID) -> EssStoryItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        story = self._stories.get_story(ctx, story_id)
        if story is None or story.company_id != emp.company_id:
            raise NotFoundException("Story not found")
        now = datetime.now(timezone.utc)
        if story.status != "active" or story.expires_at <= now:
            raise NotFoundException("Story has expired")

        existing = self._stories.get_like_any(story_id=story.id, employee_id=emp.id)
        if existing and not existing.is_deleted:
            self._stories.soft_delete_like(existing, deleted_by=ctx.user_id)
            story.like_count = max(0, int(story.like_count) - 1)
            liked = False
        elif existing and existing.is_deleted:
            self._stories.restore_like(existing, updated_by=ctx.user_id)
            story.like_count = int(story.like_count) + 1
            liked = True
        else:
            self._stories.add_like(
                HrEssStoryLike(
                    tenant_id=ctx.tenant_id,
                    company_id=emp.company_id,
                    branch_id=emp.branch_id,
                    story_id=story.id,
                    employee_id=emp.id,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
            story.like_count = int(story.like_count) + 1
            liked = True
        story.updated_by = ctx.user_id
        self._db.flush()

        authors = self._author_map({story.author_employee_id})
        viewed = story.id in self._stories.viewed_story_ids(
            viewer_employee_id=emp.id, story_ids=[story.id]
        )
        return self._to_item(story, authors=authors, viewed=viewed, liked=liked)

    def mark_viewed(self, ctx: TenantContext, story_id: UUID) -> EssStoryItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        story = self._stories.get_story(ctx, story_id)
        if story is None or story.company_id != emp.company_id:
            raise NotFoundException("Story not found")
        now = datetime.now(timezone.utc)
        if story.status != "active" or story.expires_at <= now:
            raise NotFoundException("Story has expired")

        existing = self._stories.get_view_any(
            story_id=story.id, viewer_employee_id=emp.id
        )
        if existing and not existing.is_deleted:
            pass
        elif existing and existing.is_deleted:
            self._stories.restore_view(existing, updated_by=ctx.user_id)
        else:
            self._stories.add_view(
                HrEssStoryView(
                    tenant_id=ctx.tenant_id,
                    company_id=emp.company_id,
                    branch_id=emp.branch_id,
                    story_id=story.id,
                    viewer_employee_id=emp.id,
                    viewed_at=now,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )

        liked = story.id in self._stories.liked_story_ids(
            employee_id=emp.id, story_ids=[story.id]
        )
        authors = self._author_map({story.author_employee_id})
        return self._to_item(story, authors=authors, viewed=True, liked=liked)

    def download_media(self, ctx: TenantContext, story_id: UUID):
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        story = self._stories.get_story(ctx, story_id)
        if story is None:
            # Highlighted stories may be expired but kept readable.
            story = self._stories.get_story_any(ctx, story_id)
        if story is None or story.company_id != emp.company_id:
            raise NotFoundException("Story not found")
        if story.status == "hidden":
            raise NotFoundException("Story not found")
        now = datetime.now(timezone.utc)
        active = story.status == "active" and story.expires_at > now and not story.is_deleted
        if not active:
            in_highlight = bool(
                self._stories.story_ids_in_highlights([story.id])
            )
            if not in_highlight:
                raise NotFoundException("Story has expired")
        return load_story_media_download(story.storage_uri, story.file_name)

    def list_viewers(
        self, ctx: TenantContext, story_id: UUID
    ) -> list[EssStoryViewerItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        story = self._stories.get_story(ctx, story_id)
        if story is None or story.company_id != emp.company_id:
            raise NotFoundException("Story not found")
        if story.author_employee_id != emp.id:
            raise ForbiddenException("Only the author can see story viewers")

        rows = self._stories.list_viewers(story_id=story.id, limit=100)
        authors = self._author_map({r.viewer_employee_id for r in rows})
        out: list[EssStoryViewerItem] = []
        for row in rows:
            name, code = authors.get(row.viewer_employee_id, ("Employee", ""))
            out.append(
                EssStoryViewerItem(
                    id=row.id,
                    story_id=row.story_id,
                    employee_id=row.viewer_employee_id,
                    employee_name=name,
                    employee_code=code,
                    viewed_at=row.viewed_at,
                )
            )
        return out

    def list_highlights(
        self, ctx: TenantContext, owner_employee_id: UUID
    ) -> list[EssStoryHighlightItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        rows = self._stories.list_highlights_for_owner(
            ctx, company_id=emp.company_id, owner_employee_id=owner_employee_id
        )
        out: list[EssStoryHighlightItem] = []
        for row in rows:
            cover_url = (
                f"/ess/stories/{row.cover_story_id}/media/download"
                if row.cover_story_id
                else None
            )
            out.append(
                EssStoryHighlightItem(
                    id=row.id,
                    owner_employee_id=row.owner_employee_id,
                    title=row.title,
                    cover_story_id=row.cover_story_id,
                    cover_url=cover_url,
                    item_count=self._stories.count_highlight_items(highlight_id=row.id),
                    sort_order=int(row.sort_order or 0),
                    created_at=row.created_at,
                )
            )
        return out

    def list_highlight_stories(
        self, ctx: TenantContext, highlight_id: UUID
    ) -> list[EssStoryItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        highlight = self._stories.get_highlight(ctx, highlight_id)
        if highlight is None or highlight.company_id != emp.company_id:
            raise NotFoundException("Highlight not found")

        items = self._stories.list_highlight_items(highlight_id=highlight.id)
        stories: list[HrEssStory] = []
        for item in items:
            story = self._stories.get_story_any(ctx, item.story_id)
            if story is None or story.status == "hidden":
                continue
            stories.append(story)

        story_ids = [s.id for s in stories]
        viewed = self._stories.viewed_story_ids(
            viewer_employee_id=emp.id, story_ids=story_ids
        )
        liked = self._stories.liked_story_ids(employee_id=emp.id, story_ids=story_ids)
        authors = self._author_map({s.author_employee_id for s in stories})
        return [
            self._to_item(
                s,
                authors=authors,
                viewed=s.id in viewed,
                liked=s.id in liked,
                view_count=0,
            )
            for s in stories
        ]

    def create_highlight(
        self, ctx: TenantContext, body: EssStoryHighlightCreate
    ) -> EssStoryHighlightItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        title = (body.title or "").strip()
        if not title:
            raise AppException("Highlight title is required")

        existing = self._stories.list_highlights_for_owner(
            ctx, company_id=emp.company_id, owner_employee_id=emp.id
        )
        if len(existing) >= MAX_HIGHLIGHTS_PER_USER:
            raise AppException(f"You can have up to {MAX_HIGHLIGHTS_PER_USER} highlights")

        story = self._require_own_story_for_highlight(ctx, emp.id, emp.company_id, body.story_id)
        highlight = HrEssStoryHighlight(
            tenant_id=ctx.tenant_id,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            owner_employee_id=emp.id,
            title=title[:40],
            cover_story_id=story.id,
            sort_order=len(existing),
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._stories.add_highlight(highlight)
        self._stories.add_highlight_item(
            HrEssStoryHighlightItem(
                tenant_id=ctx.tenant_id,
                company_id=emp.company_id,
                branch_id=emp.branch_id,
                highlight_id=highlight.id,
                story_id=story.id,
                sort_order=0,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
        # Ensure expiry job does not soft-delete this story.
        if story.status == "expired":
            story.is_deleted = False
            story.deleted_at = None
            story.deleted_by = None
        self._db.flush()
        return EssStoryHighlightItem(
            id=highlight.id,
            owner_employee_id=highlight.owner_employee_id,
            title=highlight.title,
            cover_story_id=highlight.cover_story_id,
            cover_url=f"/ess/stories/{story.id}/media/download",
            item_count=1,
            sort_order=int(highlight.sort_order or 0),
            created_at=highlight.created_at,
        )

    def add_story_to_highlight(
        self, ctx: TenantContext, highlight_id: UUID, body: EssStoryHighlightAddStory
    ) -> EssStoryHighlightItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        highlight = self._stories.get_highlight(ctx, highlight_id)
        if highlight is None or highlight.company_id != emp.company_id:
            raise NotFoundException("Highlight not found")
        if highlight.owner_employee_id != emp.id:
            raise ForbiddenException("Only the owner can edit this highlight")

        items = self._stories.list_highlight_items(highlight_id=highlight.id)
        if len(items) >= MAX_ITEMS_PER_HIGHLIGHT:
            raise AppException(
                f"A highlight can hold up to {MAX_ITEMS_PER_HIGHLIGHT} stories"
            )

        story = self._require_own_story_for_highlight(
            ctx, emp.id, emp.company_id, body.story_id
        )
        existing = self._stories.get_highlight_item_any(
            highlight_id=highlight.id, story_id=story.id
        )
        if existing and not existing.is_deleted:
            raise AppException("This story is already in the highlight")
        if existing and existing.is_deleted:
            existing.is_deleted = False
            existing.deleted_at = None
            existing.deleted_by = None
            existing.sort_order = len(items)
            existing.updated_by = ctx.user_id
        else:
            self._stories.add_highlight_item(
                HrEssStoryHighlightItem(
                    tenant_id=ctx.tenant_id,
                    company_id=emp.company_id,
                    branch_id=emp.branch_id,
                    highlight_id=highlight.id,
                    story_id=story.id,
                    sort_order=len(items),
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
        if highlight.cover_story_id is None:
            highlight.cover_story_id = story.id
        if story.status == "expired":
            story.is_deleted = False
            story.deleted_at = None
            story.deleted_by = None
        highlight.updated_by = ctx.user_id
        self._db.flush()
        rows = self.list_highlights(ctx, emp.id)
        for row in rows:
            if row.id == highlight.id:
                return row
        raise NotFoundException("Highlight not found")

    def soft_delete_highlight(
        self, ctx: TenantContext, highlight_id: UUID
    ) -> None:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        highlight = self._stories.get_highlight(ctx, highlight_id)
        if highlight is None or highlight.company_id != emp.company_id:
            raise NotFoundException("Highlight not found")
        if highlight.owner_employee_id != emp.id:
            raise ForbiddenException("Only the owner can delete this highlight")
        self._stories.soft_delete_highlight(highlight, deleted_by=ctx.user_id)

    def _require_own_story_for_highlight(
        self,
        ctx: TenantContext,
        employee_id: UUID,
        company_id: UUID,
        story_id: UUID,
    ) -> HrEssStory:
        story = self._stories.get_story(ctx, story_id)
        if story is None:
            story = self._stories.get_story_any(ctx, story_id)
        if story is None or story.company_id != company_id:
            raise NotFoundException("Story not found")
        if story.author_employee_id != employee_id:
            raise ForbiddenException("You can only highlight your own stories")
        if story.status == "hidden":
            raise NotFoundException("Story not found")
        return story

    def _notify_mention(
        self,
        ctx: TenantContext,
        *,
        author_name: str,
        story_id: UUID,
        mentioned_employee_id: UUID,
    ) -> None:
        from modules.foundation.service.notification_service import NotificationService
        from modules.master_data.models.employee import MasterEmployee

        target = self._db.get(MasterEmployee, mentioned_employee_id)
        if target is None or target.user_id is None:
            return
        if target.company_id != ctx.company_id and target.tenant_id != ctx.tenant_id:
            return

        notif = NotificationService(self._db)
        tpl = notif.get_or_create_template(
            tenant_id=ctx.tenant_id,
            template_code="ess.story_mention",
            template_name="Story mention",
            channel="in_app",
            subject_template="{{title}}",
            body_template="{{body}}",
            created_by=ctx.user_id,
        )
        notif.send(
            tenant_id=ctx.tenant_id,
            template_id=tpl.id,
            event_type="ess.story.mention",
            recipient_user_id=target.user_id,
            recipient_address=None,
            payload_json={
                "title": f"{author_name} mentioned you in a story",
                "body": "Open Stories on Feed to view it before it expires.",
                "kind": "ess_story_mention",
                "entity_type": "hr_ess_story",
                "entity_id": str(story_id),
                "href": "/feed",
            },
            created_by=ctx.user_id,
        )

    def _enqueue_feed_broadcast(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        kind: str,
        author_name: str,
        author_employee_id: UUID,
        entity_id: UUID,
    ) -> None:
        """Never fan-out notifies inline — that blocked publish for 60s+ with ~280 users."""
        try:
            from modules.ess.tasks import broadcast_feed_activity

            broadcast_feed_activity.delay(
                str(ctx.tenant_id),
                str(ctx.user_id),
                str(company_id),
                kind,
                author_name,
                str(author_employee_id),
                str(entity_id),
                ctx.user_type or "employee",
            )
        except Exception:  # noqa: BLE001
            logger.exception(
                "story broadcast enqueue failed kind=%s entity=%s", kind, entity_id
            )

    @staticmethod
    def _decode_base64(value: str) -> bytes:
        payload = (value or "").strip()
        if "," in payload and payload.lower().startswith("data:"):
            payload = payload.split(",", 1)[1]
        try:
            return base64.b64decode(payload, validate=False)
        except (binascii.Error, ValueError) as exc:
            raise AppException("Invalid media encoding") from exc
