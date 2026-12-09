"""Quality-preserving compress for ESS feed / story uploads.

Images: EXIF-aware resize + progressive JPEG (Pillow).
Videos: shared FFmpeg H.264 preset used by feed async + story sync paths.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

logger = logging.getLogger(__name__)

# Feed carousel / detail — sharp on phone, much smaller than 12MP camera files.
FEED_IMAGE_MAX_EDGE = 1600
FEED_IMAGE_JPEG_QUALITY = 85

# Stories are full-bleed 9:16 on a phone column (~1080 wide is plenty).
STORY_IMAGE_MAX_EDGE = 1080
STORY_IMAGE_JPEG_QUALITY = 84

FEED_VIDEO_MAX_WIDTH = 1280
STORY_VIDEO_MAX_WIDTH = 720
FEED_VIDEO_CRF = 26
STORY_VIDEO_CRF = 27
FEED_VIDEO_MAX_SECONDS = 60
STORY_VIDEO_MAX_SECONDS = 15


@dataclass(frozen=True)
class CompressedImage:
    raw: bytes
    content_type: str
    file_name: str
    width: int
    height: int


def ffmpeg_bin() -> str | None:
    return shutil.which("ffmpeg")


def compress_image_bytes(
    raw: bytes,
    *,
    file_name: str,
    max_edge: int,
    jpeg_quality: int,
) -> CompressedImage:
    """Resize long edge and encode progressive JPEG. Falls back to original on failure."""
    try:
        from PIL import Image, ImageOps
    except ImportError:
        logger.warning("Pillow missing — storing original image bytes")
        return CompressedImage(
            raw=raw,
            content_type="application/octet-stream",
            file_name=file_name,
            width=0,
            height=0,
        )

    try:
        with Image.open(BytesIO(raw)) as img:
            img = ImageOps.exif_transpose(img)
            width, height = img.size
            if width <= 0 or height <= 0:
                raise ValueError("invalid image size")

            long_edge = max(width, height)
            if long_edge > max_edge:
                scale = max_edge / float(long_edge)
                new_size = (
                    max(1, int(round(width * scale))),
                    max(1, int(round(height * scale))),
                )
                img = img.resize(new_size, Image.Resampling.LANCZOS)
                width, height = img.size

            # Flatten alpha onto white so JPEG stays lean for feed/stories.
            if img.mode in ("RGBA", "LA") or (
                img.mode == "P" and "transparency" in img.info
            ):
                rgba = img.convert("RGBA")
                background = Image.new("RGB", rgba.size, (255, 255, 255))
                background.paste(rgba, mask=rgba.split()[-1])
                img = background
            elif img.mode != "RGB":
                img = img.convert("RGB")

            out = BytesIO()
            img.save(
                out,
                format="JPEG",
                quality=jpeg_quality,
                optimize=True,
                progressive=True,
            )
            compressed = out.getvalue()

            # Keep original only when somehow larger after encode (rare tiny PNG icons).
            if len(compressed) >= len(raw) and long_edge <= max_edge and raw.startswith(
                b"\xff\xd8\xff"
            ):
                return CompressedImage(
                    raw=raw,
                    content_type="image/jpeg",
                    file_name=_force_jpg_name(file_name),
                    width=width,
                    height=height,
                )

            return CompressedImage(
                raw=compressed,
                content_type="image/jpeg",
                file_name=_force_jpg_name(file_name),
                width=width,
                height=height,
            )
    except Exception:
        logger.exception("image compress failed — storing original")
        return CompressedImage(
            raw=raw,
            content_type="application/octet-stream",
            file_name=file_name,
            width=0,
            height=0,
        )


def compress_video_bytes(
    raw: bytes,
    *,
    max_width: int,
    crf: int,
    max_seconds: int,
    timeout_sec: int = 180,
) -> bytes | None:
    """Return H.264 MP4 bytes, or None if FFmpeg is unavailable / fails."""
    ffmpeg = ffmpeg_bin()
    if ffmpeg is None:
        return None
    try:
        with tempfile.TemporaryDirectory(prefix="ess-media-") as tmp:
            src = Path(tmp) / "input.bin"
            out = Path(tmp) / "output.mp4"
            src.write_bytes(raw)
            cmd = [
                ffmpeg,
                "-y",
                "-i",
                str(src),
                "-t",
                str(max_seconds),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                str(crf),
                "-vf",
                f"scale='min({max_width},iw)':-2",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-movflags",
                "+faststart",
                str(out),
            ]
            proc = subprocess.run(
                cmd, capture_output=True, text=True, timeout=timeout_sec
            )
            if proc.returncode != 0 or not out.is_file():
                logger.error(
                    "ffmpeg compress failed: %s",
                    (proc.stderr or "")[-800:],
                )
                return None
            compressed = out.read_bytes()
            if not compressed:
                return None
            # Prefer original when compress somehow grew the file.
            if len(compressed) >= len(raw):
                return None
            return compressed
    except Exception:
        logger.exception("video compress failed")
        return None


def _force_jpg_name(file_name: str) -> str:
    stem = Path(file_name or "photo").stem or "photo"
    return f"{stem}.jpg"
