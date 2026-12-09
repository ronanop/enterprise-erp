"""ESS Instagram-style workplace feed — posts, media, likes, comments."""

from __future__ import annotations

import base64
import binascii
import logging
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import AppException, ForbiddenException, NotFoundException
from modules.ess.feed_storage import (
    MAX_PHOTOS_PER_POST,
    MAX_VIDEO_SECONDS,
    load_feed_media_download,
    save_feed_media_bytes,
)
from modules.ess.schemas import (
    EssFeedAuthorProfile,
    EssFeedCommentCreate,
    EssFeedCommentItem,
    EssFeedLikeItem,
    EssFeedMediaItem,
    EssFeedPostCreate,
    EssFeedPostItem,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.ess_feed import (
    HrEssFeedComment,
    HrEssFeedLike,
    HrEssFeedMedia,
    HrEssFeedPost,
)
from modules.hr.repository.ess_feed_repository import EssFeedRepository

logger = logging.getLogger(__name__)

ASPECT_RATIOS = frozenset({"1:1", "3:4", "4:3"})


class EssFeedService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._feed = EssFeedRepository(db)

    def _author_map(self, employee_ids: set[UUID]) -> dict[UUID, tuple[str, str]]:
        out: dict[UUID, tuple[str, str]] = {}
        for eid in employee_ids:
            # Lightweight: load via repository get when available
            row = self._db.get(
                __import__(
                    "modules.master_data.models.employee", fromlist=["MasterEmployee"]
                ).MasterEmployee,
                eid,
            )
            if row is None:
                continue
            name = f"{row.first_name} {row.last_name or ''}".strip()
            out[eid] = (name, row.employee_code)
        return out

    def _profile_photo_map(
        self, employee_ids: set[UUID]
    ) -> dict[UUID, datetime | None]:
        """employee_id → social_photo_updated_at when an iConnect+ avatar is set."""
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

    @staticmethod
    def _photo_url(employee_id: UUID) -> str:
        return f"/ess/employees/{employee_id}/photo"

    def _to_post_item(
        self,
        post: HrEssFeedPost,
        media: list[HrEssFeedMedia],
        *,
        liked: bool,
        authors: dict[UUID, tuple[str, str]],
        photos: dict[UUID, datetime | None] | None = None,
    ) -> EssFeedPostItem:
        author_name, author_code = authors.get(post.author_employee_id, ("Employee", ""))
        photo_map = photos or {}
        has_photo = post.author_employee_id in photo_map
        return EssFeedPostItem(
            id=post.id,
            author_employee_id=post.author_employee_id,
            author_name=author_name,
            author_employee_code=author_code,
            author_has_profile_photo=has_photo,
            author_profile_photo_url=(
                self._photo_url(post.author_employee_id) if has_photo else None
            ),
            author_profile_photo_updated_at=photo_map.get(post.author_employee_id),
            caption=post.caption,
            aspect_ratio=post.aspect_ratio,
            status=post.status,
            like_count=post.like_count,
            comment_count=post.comment_count,
            liked_by_me=liked,
            published_at=post.published_at or post.created_at,
            media=[
                EssFeedMediaItem(
                    id=m.id,
                    media_type=m.media_type,
                    sort_order=m.sort_order,
                    content_type=m.content_type,
                    width=m.width,
                    height=m.height,
                    duration_seconds=m.duration_seconds,
                    processing_status=m.processing_status,
                    url=f"/ess/feed/media/{m.id}/download",
                )
                for m in media
            ],
        )

    def list_feed(
        self,
        ctx: TenantContext,
        *,
        limit: int = 20,
        before: datetime | None = None,
    ) -> list[EssFeedPostItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        posts = self._feed.list_posts(ctx, company_id=emp.company_id, limit=limit, before=before)
        post_ids = [p.id for p in posts]
        media_rows = self._feed.list_media_for_posts(post_ids)
        by_post: dict[UUID, list[HrEssFeedMedia]] = {pid: [] for pid in post_ids}
        for m in media_rows:
            by_post.setdefault(m.post_id, []).append(m)
        liked = self._feed.liked_post_ids(employee_id=emp.id, post_ids=post_ids)
        author_ids = {p.author_employee_id for p in posts}
        authors = self._author_map(author_ids)
        photos = self._profile_photo_map(author_ids)
        return [
            self._to_post_item(
                p,
                by_post.get(p.id, []),
                liked=p.id in liked,
                authors=authors,
                photos=photos,
            )
            for p in posts
        ]

    def get_post(self, ctx: TenantContext, post_id: UUID) -> EssFeedPostItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        post = self._feed.get_post(ctx, post_id)
        if post is None or post.company_id != emp.company_id:
            raise NotFoundException("Post not found")
        media = self._feed.list_media_for_posts([post.id])
        liked = post.id in self._feed.liked_post_ids(employee_id=emp.id, post_ids=[post.id])
        authors = self._author_map({post.author_employee_id})
        photos = self._profile_photo_map({post.author_employee_id})
        return self._to_post_item(
            post, media, liked=liked, authors=authors, photos=photos
        )

    def get_author_profile(
        self, ctx: TenantContext, employee_id: UUID, *, limit: int = 48
    ) -> EssFeedAuthorProfile:
        from modules.ess.service import EssService
        from modules.master_data.models.employee import MasterEmployee
        from modules.organization.models.hierarchy import OrgDepartment

        me = EssService(self._db).resolve_employee(ctx)
        author = self._db.get(MasterEmployee, employee_id)
        if (
            author is None
            or author.is_deleted
            or author.tenant_id != ctx.tenant_id
            or author.company_id != me.company_id
        ):
            raise NotFoundException("Profile not found")

        posts = self._feed.list_posts(
            ctx,
            company_id=me.company_id,
            author_employee_id=author.id,
            limit=limit,
        )
        post_ids = [p.id for p in posts]
        media_rows = self._feed.list_media_for_posts(post_ids)
        by_post: dict[UUID, list[HrEssFeedMedia]] = {pid: [] for pid in post_ids}
        for m in media_rows:
            by_post.setdefault(m.post_id, []).append(m)
        liked = self._feed.liked_post_ids(employee_id=me.id, post_ids=post_ids)
        authors = self._author_map({author.id})
        photos = self._profile_photo_map({author.id})
        items = [
            self._to_post_item(
                p,
                by_post.get(p.id, []),
                liked=p.id in liked,
                authors=authors,
                photos=photos,
            )
            for p in posts
        ]
        post_count = self._feed.count_posts_by_author(
            ctx, company_id=me.company_id, author_employee_id=author.id
        )
        dept_name = None
        if author.department_id:
            dept = self._db.get(OrgDepartment, author.department_id)
            if dept is not None:
                dept_name = getattr(dept, "department_name", None)
        display = authors.get(author.id, ("Employee", ""))[0]
        has_photo = author.id in photos
        return EssFeedAuthorProfile(
            employee_id=author.id,
            display_name=display,
            employee_code=author.employee_code or "",
            designation=author.designation or "",
            department_name=dept_name,
            is_me=author.id == me.id,
            has_profile_photo=has_photo,
            profile_photo_url=self._photo_url(author.id) if has_photo else None,
            profile_photo_updated_at=photos.get(author.id),
            post_count=post_count,
            posts=items,
        )

    def create_post(self, ctx: TenantContext, body: EssFeedPostCreate) -> EssFeedPostItem:
        from modules.ess.service import EssService
        from modules.ess.social_bootstrap import ensure_ess_social_tables

        ensure_ess_social_tables(self._db)
        emp = EssService(self._db).resolve_employee(ctx)
        aspect = (body.aspect_ratio or "1:1").strip()
        if aspect not in ASPECT_RATIOS:
            raise AppException("aspect_ratio must be one of 1:1, 3:4, 4:3")

        media_items = body.media or []
        if not media_items:
            raise AppException("Add at least one photo or video")
        if len(media_items) > MAX_PHOTOS_PER_POST:
            raise AppException(f"Maximum {MAX_PHOTOS_PER_POST} media items per post")

        image_count = sum(1 for m in media_items if m.media_type == "image")
        video_count = sum(1 for m in media_items if m.media_type == "video")
        if video_count > 1:
            raise AppException("Only one video is allowed per post")
        if video_count and image_count:
            raise AppException("Post either photos (up to 10) or a single video, not both")
        if image_count > MAX_PHOTOS_PER_POST:
            raise AppException(f"Maximum {MAX_PHOTOS_PER_POST} photos per post")

        needs_processing = False
        post = HrEssFeedPost(
            tenant_id=ctx.tenant_id,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            author_employee_id=emp.id,
            caption=(body.caption or "").strip() or None,
            aspect_ratio=aspect,
            status="published",
            published_at=datetime.now(timezone.utc),
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._feed.add_post(post)

        saved_media: list[HrEssFeedMedia] = []
        for index, item in enumerate(media_items):
            raw = self._decode_base64(item.content_base64)
            width = item.width
            height = item.height
            file_name = item.file_name or f"media-{index}"
            if item.media_type == "video":
                duration = item.duration_seconds or 0
                if duration > MAX_VIDEO_SECONDS:
                    raise AppException(
                        f"Videos must be {MAX_VIDEO_SECONDS} seconds or shorter"
                    )
                uri, content_type, size = save_feed_media_bytes(
                    company_id=emp.company_id,
                    employee_id=emp.id,
                    file_name=file_name or "video.mp4",
                    raw=raw,
                    media_kind="video",
                )
                processing = "pending"
                needs_processing = True
            else:
                from modules.ess.media_compress import (
                    FEED_IMAGE_JPEG_QUALITY,
                    FEED_IMAGE_MAX_EDGE,
                    compress_image_bytes,
                )

                compressed = compress_image_bytes(
                    raw,
                    file_name=file_name or "photo.jpg",
                    max_edge=FEED_IMAGE_MAX_EDGE,
                    jpeg_quality=FEED_IMAGE_JPEG_QUALITY,
                )
                raw = compressed.raw
                file_name = compressed.file_name
                if compressed.width > 0 and compressed.height > 0:
                    width = compressed.width
                    height = compressed.height
                uri, content_type, size = save_feed_media_bytes(
                    company_id=emp.company_id,
                    employee_id=emp.id,
                    file_name=file_name,
                    raw=raw,
                    media_kind="image",
                )
                if compressed.content_type.startswith("image/"):
                    content_type = compressed.content_type
                processing = "ready"

            row = HrEssFeedMedia(
                tenant_id=ctx.tenant_id,
                company_id=emp.company_id,
                branch_id=emp.branch_id,
                post_id=post.id,
                media_type=item.media_type,
                sort_order=index,
                file_name=file_name,
                content_type=content_type,
                storage_uri=uri,
                byte_size=size,
                width=width,
                height=height,
                duration_seconds=item.duration_seconds,
                processing_status=processing,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
            self._feed.add_media(row)
            saved_media.append(row)

        if needs_processing:
            post.status = "processing"
            self._db.flush()
            self._enqueue_video_compress([m.id for m in saved_media if m.media_type == "video"])

        authors = self._author_map({emp.id})
        photos = self._profile_photo_map({emp.id})
        author_name = authors.get(emp.id, ("Employee", ""))[0]
        self._enqueue_feed_broadcast(
            ctx,
            company_id=emp.company_id,
            kind="post",
            author_name=author_name,
            author_employee_id=emp.id,
            entity_id=post.id,
        )
        return self._to_post_item(
            post, saved_media, liked=False, authors=authors, photos=photos
        )

    def toggle_like(self, ctx: TenantContext, post_id: UUID) -> EssFeedPostItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        post = self._feed.get_post(ctx, post_id)
        if post is None or post.company_id != emp.company_id:
            raise NotFoundException("Post not found")

        existing = self._feed.get_like_any(post_id=post.id, employee_id=emp.id)
        if existing and not existing.is_deleted:
            self._feed.soft_delete_like(existing, deleted_by=ctx.user_id)
            post.like_count = max(0, int(post.like_count) - 1)
            liked = False
        elif existing and existing.is_deleted:
            self._feed.restore_like(existing, updated_by=ctx.user_id)
            post.like_count = int(post.like_count) + 1
            liked = True
        else:
            self._feed.add_like(
                HrEssFeedLike(
                    tenant_id=ctx.tenant_id,
                    company_id=emp.company_id,
                    branch_id=emp.branch_id,
                    post_id=post.id,
                    employee_id=emp.id,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
            post.like_count = int(post.like_count) + 1
            liked = True
        post.updated_by = ctx.user_id
        self._db.flush()
        media = self._feed.list_media_for_posts([post.id])
        authors = self._author_map({post.author_employee_id})
        photos = self._profile_photo_map({post.author_employee_id})
        return self._to_post_item(
            post, media, liked=liked, authors=authors, photos=photos
        )

    def list_likes(self, ctx: TenantContext, post_id: UUID) -> list[EssFeedLikeItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        post = self._feed.get_post(ctx, post_id)
        if post is None or post.company_id != emp.company_id:
            raise NotFoundException("Post not found")
        rows = self._feed.list_likes(post.id)
        authors = self._author_map({r.employee_id for r in rows})
        return [
            EssFeedLikeItem(
                id=r.id,
                post_id=r.post_id,
                employee_id=r.employee_id,
                employee_name=authors.get(r.employee_id, ("Employee", ""))[0],
                employee_code=authors.get(r.employee_id, ("", ""))[1],
                created_at=r.created_at,
            )
            for r in rows
        ]

    def list_comments(self, ctx: TenantContext, post_id: UUID) -> list[EssFeedCommentItem]:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        post = self._feed.get_post(ctx, post_id)
        if post is None or post.company_id != emp.company_id:
            raise NotFoundException("Post not found")
        rows = self._feed.list_comments(post.id)
        author_ids = {r.author_employee_id for r in rows}
        authors = self._author_map(author_ids)
        photos = self._profile_photo_map(author_ids)
        return [
            EssFeedCommentItem(
                id=r.id,
                post_id=r.post_id,
                author_employee_id=r.author_employee_id,
                author_name=authors.get(r.author_employee_id, ("Employee", ""))[0],
                author_has_profile_photo=r.author_employee_id in photos,
                author_profile_photo_url=(
                    self._photo_url(r.author_employee_id)
                    if r.author_employee_id in photos
                    else None
                ),
                author_profile_photo_updated_at=photos.get(r.author_employee_id),
                body=r.body,
                is_edited=r.is_edited,
                created_at=r.created_at,
            )
            for r in rows
        ]

    def add_comment(
        self, ctx: TenantContext, post_id: UUID, body: EssFeedCommentCreate
    ) -> EssFeedCommentItem:
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        post = self._feed.get_post(ctx, post_id)
        if post is None or post.company_id != emp.company_id:
            raise NotFoundException("Post not found")
        text = (body.body or "").strip()
        if not text:
            raise AppException("Comment cannot be empty")
        if len(text) > 2000:
            raise AppException("Comment is too long")

        row = HrEssFeedComment(
            tenant_id=ctx.tenant_id,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            post_id=post.id,
            author_employee_id=emp.id,
            body=text,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._feed.add_comment(row)
        post.comment_count = int(post.comment_count) + 1
        post.updated_by = ctx.user_id
        self._db.flush()
        photos = self._profile_photo_map({emp.id})
        has_photo = emp.id in photos
        return EssFeedCommentItem(
            id=row.id,
            post_id=row.post_id,
            author_employee_id=row.author_employee_id,
            author_name=f"{emp.first_name} {emp.last_name or ''}".strip(),
            author_has_profile_photo=has_photo,
            author_profile_photo_url=self._photo_url(emp.id) if has_photo else None,
            author_profile_photo_updated_at=photos.get(emp.id),
            body=row.body,
            is_edited=False,
            created_at=row.created_at,
        )

    def download_media(self, ctx: TenantContext, media_id: UUID):
        from modules.ess.service import EssService

        emp = EssService(self._db).resolve_employee(ctx)
        media = self._feed.get_media(ctx, media_id)
        if media is None or media.company_id != emp.company_id:
            raise NotFoundException("Media not found")
        uri = media.processed_storage_uri or media.storage_uri
        return load_feed_media_download(uri, media.file_name)

    @staticmethod
    def _decode_base64(value: str) -> bytes:
        payload = (value or "").strip()
        if "," in payload and payload.lower().startswith("data:"):
            payload = payload.split(",", 1)[1]
        try:
            return base64.b64decode(payload, validate=False)
        except (binascii.Error, ValueError) as exc:
            raise AppException("Invalid media encoding") from exc

    def _enqueue_video_compress(self, media_ids: list[UUID]) -> None:
        if not media_ids:
            return
        try:
            from modules.ess.tasks import compress_feed_video

            for mid in media_ids:
                compress_feed_video.delay(str(mid))
        except Exception:
            # Worker optional in local/dev — media stays pending until task runs.
            pass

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
                "feed broadcast enqueue failed kind=%s entity=%s", kind, entity_id
            )
