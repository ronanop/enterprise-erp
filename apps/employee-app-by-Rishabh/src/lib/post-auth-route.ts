import type { Href } from "expo-router";
import type { EssFaceStatus } from "@/types/api";
import { env } from "@/utils/env";

export type PostAuthDecision =
  | { kind: "force-change-password" }
  | { kind: "face-enroll"; next: string }
  | { kind: "home"; href: Href };

const HOME: Href = "/(tabs)/feed";
const DEFAULT_NEXT = "/(tabs)/feed";

/**
 * Decide where to send the user after login / unlock / password change.
 * Order: password → home.
 *
 * Forced face enroll is off while punch face-match is disabled. When
 * re-enabling punch face match, restore the `!face.enrolled → face-enroll`
 * branch below.
 */
export function resolvePostAuthRoute(opts: {
  mustChangePassword?: boolean;
  face?: Pick<
    EssFaceStatus,
    "enrolled" | "enabled" | "verification_required"
  > | null;
  next?: string;
}): PostAuthDecision {
  if (opts.mustChangePassword) {
    return { kind: "force-change-password" };
  }

  if (env.useMock) {
    return { kind: "home", href: HOME };
  }

  // Punch no longer requires face match — skip forced enroll for now.
  return { kind: "home", href: HOME };
}

/** Resolve the post-auth destination (async wrapper for callers). */
export async function resolvePostAuthRouteAsync(opts: {
  mustChangePassword?: boolean;
  next?: string;
}): Promise<PostAuthDecision> {
  return resolvePostAuthRoute({
    mustChangePassword: opts.mustChangePassword,
    face: null,
    next: opts.next ?? DEFAULT_NEXT,
  });
}

/** Apply a decision with expo-router `replace`. */
export function hrefForPostAuthDecision(decision: PostAuthDecision): Href {
  switch (decision.kind) {
    case "force-change-password":
      return "/force-change-password";
    case "face-enroll":
      return {
        pathname: "/face-verify",
        params: { mode: "enroll", next: decision.next },
      };
    case "home":
      return decision.href;
  }
}
