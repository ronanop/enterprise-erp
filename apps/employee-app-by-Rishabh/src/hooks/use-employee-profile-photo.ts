import { useEffect, useMemo, useState } from "react";
import { resolveFeedMediaUri } from "@/lib/feed-media";
import { env } from "@/utils/env";

type PhotoSource = {
  employeeId?: string | null;
  hasPhoto?: boolean | null;
  photoUrl?: string | null;
  updatedAt?: string | null;
};

/**
 * Authenticated blob/file URI for a same-company employee's iConnect+ social avatar.
 * Used on feed profiles, post cards, comments, and story tray — never attendance selfie.
 */
export function useEmployeeProfilePhotoUri(source: PhotoSource): string | null {
  const [uri, setUri] = useState<string | null>(null);

  const cacheKey = useMemo(() => {
    if (!source.employeeId) return null;
    if (!source.hasPhoto && !source.photoUrl) return null;
    const path =
      source.photoUrl?.trim() ||
      `/ess/employees/${source.employeeId}/photo`;
    return `${path}|${source.updatedAt ?? "1"}`;
  }, [
    source.employeeId,
    source.hasPhoto,
    source.photoUrl,
    source.updatedAt,
  ]);

  useEffect(() => {
    let cancelled = false;
    if (env.useMock || !cacheKey) {
      setUri(null);
      return;
    }
    const path = cacheKey.split("|")[0];
    void (async () => {
      try {
        const next = await resolveFeedMediaUri(path, cacheKey);
        if (!cancelled) setUri(next);
      } catch {
        if (!cancelled) setUri(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  return uri;
}
