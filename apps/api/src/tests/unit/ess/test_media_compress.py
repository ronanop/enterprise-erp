"""ESS feed/story image compress keeps dimensions and shrinks large JPEGs."""

from __future__ import annotations

from io import BytesIO

from PIL import Image

from modules.ess.media_compress import (
    FEED_IMAGE_JPEG_QUALITY,
    FEED_IMAGE_MAX_EDGE,
    compress_image_bytes,
)


def _jpeg_bytes(width: int, height: int, quality: int = 95) -> bytes:
    img = Image.new("RGB", (width, height), color=(32, 96, 180))
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


def test_compress_image_resizes_long_edge_and_encodes_jpeg():
    raw = _jpeg_bytes(4000, 3000)
    out = compress_image_bytes(
        raw,
        file_name="camera.HEIC",
        max_edge=FEED_IMAGE_MAX_EDGE,
        jpeg_quality=FEED_IMAGE_JPEG_QUALITY,
    )
    assert out.file_name.endswith(".jpg")
    assert out.content_type == "image/jpeg"
    assert out.width == FEED_IMAGE_MAX_EDGE
    assert out.height == 1200
    assert len(out.raw) < len(raw)
    assert out.raw.startswith(b"\xff\xd8\xff")


def test_compress_image_preserves_small_photos():
    raw = _jpeg_bytes(800, 600, quality=85)
    out = compress_image_bytes(
        raw,
        file_name="small.jpg",
        max_edge=FEED_IMAGE_MAX_EDGE,
        jpeg_quality=FEED_IMAGE_JPEG_QUALITY,
    )
    assert out.width == 800
    assert out.height == 600
    assert out.content_type == "image/jpeg"
