const MB = 1024 * 1024;

/** Matches DEFAULT_MAX_UPLOAD_BYTES in apps/api/src/shared/upload_safety.py. */
export const CRM_MAX_FILE_MB = 25;
/** Combined raw size per submit; base64 (~1.33x) must fit the 64MB Next proxy body limit. */
export const CRM_MAX_BATCH_MB = 40;

/** Returns a user-facing error when the selected files are too large to upload. */
export function crmUploadSizeError(files: readonly Pick<File, "name" | "size">[]): string | null {
  const oversized = files.find((file) => file.size > CRM_MAX_FILE_MB * MB);
  if (oversized) {
    return `"${oversized.name}" is ${(oversized.size / MB).toFixed(1)} MB. Each file must be ${CRM_MAX_FILE_MB} MB or smaller.`;
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > CRM_MAX_BATCH_MB * MB) {
    return `Selected files total ${(total / MB).toFixed(1)} MB. Upload ${CRM_MAX_BATCH_MB} MB or less at a time.`;
  }
  return null;
}

/** Appends newly picked files to the current selection, skipping duplicates. */
export function mergeSelectedFiles(current: readonly File[], picked: readonly File[]): File[] {
  const key = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;
  const seen = new Set(current.map(key));
  const merged = [...current];
  for (const file of picked) {
    if (seen.has(key(file))) continue;
    seen.add(key(file));
    merged.push(file);
  }
  return merged;
}
