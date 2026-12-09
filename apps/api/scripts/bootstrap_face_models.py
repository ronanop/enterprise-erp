#!/usr/bin/env python3
"""Download ESS face models into apps/api/var/face-models.

  - YuNet (OpenCV Zoo) — detection + 5 landmarks
  - AuraFace-v1 glintr100.onnx (fal.ai, Apache-2.0) — ArcFace recognition

Usage (from apps/api):
  python scripts/bootstrap_face_models.py
"""

from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL_ROOT = ROOT / "var" / "face-models"

# Detection stays on OpenCV Zoo (MIT). Recognition uses commercial-safe AuraFace.
MODELS = {
    "face_detection_yunet_2023mar.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/"
        "face_detection_yunet/face_detection_yunet_2023mar.onnx",
        100_000,  # min bytes
    ),
    "glintr100.onnx": (
        # fal/AuraFace-v1 — Apache-2.0 ArcFace R100 (~249 MB)
        "https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx",
        50_000_000,
    ),
}

_USER_AGENT = "iConnectPlus-face-bootstrap/1.0"


def _download(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=600) as resp, dest.open("wb") as out:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)


def main() -> int:
    MODEL_ROOT.mkdir(parents=True, exist_ok=True)
    for name, (url, min_bytes) in MODELS.items():
        dest = MODEL_ROOT / name
        if dest.is_file() and dest.stat().st_size >= min_bytes:
            print(f"OK {name} ({dest.stat().st_size} bytes)")
            continue
        print(f"Downloading {name} …")
        tmp = dest.with_suffix(dest.suffix + ".partial")
        try:
            if tmp.exists():
                tmp.unlink()
            _download(url, tmp)
            size = tmp.stat().st_size
            if size < min_bytes:
                tmp.unlink(missing_ok=True)
                print(
                    f"Failed: {name} too small ({size} bytes, need ≥ {min_bytes})",
                    file=sys.stderr,
                )
                return 1
            tmp.replace(dest)
        except Exception as exc:  # noqa: BLE001
            tmp.unlink(missing_ok=True)
            print(f"Failed to download {name}: {exc}", file=sys.stderr)
            return 1
        print(f"Saved {dest} ({dest.stat().st_size} bytes)")
    print("Face models ready (YuNet + AuraFace-v1).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
