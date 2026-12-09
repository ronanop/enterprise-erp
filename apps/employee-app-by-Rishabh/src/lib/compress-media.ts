import { Image, Platform } from "react-native";
import { normalizeFeedMediaFileName } from "@/lib/media-base64";

export type CompressPreset = "feed" | "story";

export type CompressedImageResult = {
  uri: string;
  fileName: string;
  width: number;
  height: number;
};

type ImageManipulatorModule = typeof import("expo-image-manipulator");

const PRESETS: Record<
  CompressPreset,
  { maxEdge: number; quality: number }
> = {
  // Phone-sharp carousel images without multi‑MB camera originals.
  feed: { maxEdge: 1600, quality: 0.82 },
  // Full-bleed 9:16 stories — 1080 on the long edge is enough.
  story: { maxEdge: 1080, quality: 0.84 },
};

/**
 * Lazy-load native image manipulator.
 * Play binary 1.0.1 may not ship ExpoImageManipulator — a top-level import
 * crashes the whole app when Feed mounts after fingerprint unlock.
 */
function loadImageManipulator(): ImageManipulatorModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-image-manipulator") as ImageManipulatorModule;
  } catch {
    return null;
  }
}

/**
 * Resize + JPEG-encode a picked image before base64 upload.
 * Keeps visual quality high while cutting upload/download weight.
 * Falls back to the original URI when the native module is missing.
 */
export async function compressImageForUpload(
  uri: string,
  fileName: string | null | undefined,
  preset: CompressPreset = "feed",
  knownSize?: { width?: number | null; height?: number | null },
): Promise<CompressedImageResult> {
  const { maxEdge, quality } = PRESETS[preset];
  const safeName = normalizeFeedMediaFileName(fileName, "image");

  if (Platform.OS === "web") {
    return compressImageWeb(uri, safeName, maxEdge, quality);
  }

  const ImageManipulator = loadImageManipulator();
  if (!ImageManipulator) {
    const size = await resolveImageSize(uri, knownSize);
    return {
      uri,
      fileName: safeName,
      width: size?.width ?? 0,
      height: size?.height ?? 0,
    };
  }

  const size = await resolveImageSize(uri, knownSize);
  const actions: { resize: { width: number } | { height: number } }[] = [];
  if (size && Math.max(size.width, size.height) > maxEdge) {
    if (size.width >= size.height) {
      actions.push({ resize: { width: maxEdge } });
    } else {
      actions.push({ resize: { height: maxEdge } });
    }
  }

  const result = await ImageManipulator.manipulateAsync(uri, actions, {
    compress: quality,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  return {
    uri: result.uri,
    fileName: safeName,
    width: result.width,
    height: result.height,
  };
}

function resolveImageSize(
  uri: string,
  known?: { width?: number | null; height?: number | null },
): Promise<{ width: number; height: number } | null> {
  if (known?.width && known?.height && known.width > 0 && known.height > 0) {
    return Promise.resolve({ width: known.width, height: known.height });
  }
  return new Promise((resolve) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      () => resolve(null),
    );
  });
}

async function compressImageWeb(
  uri: string,
  fileName: string,
  maxEdge: number,
  quality: number,
): Promise<CompressedImageResult> {
  const blob = await (await fetch(uri)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    const longEdge = Math.max(width, height);
    const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas unavailable for image compress");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("JPEG encode failed"))),
        "image/jpeg",
        quality,
      );
    });

    // Prefer compressed only when it actually shrinks (or we resized).
    if (outBlob.size >= blob.size && scale >= 1) {
      return {
        uri,
        fileName,
        width,
        height,
      };
    }

    return {
      uri: URL.createObjectURL(outBlob),
      fileName,
      width: targetW,
      height: targetH,
    };
  } finally {
    bitmap.close();
  }
}
