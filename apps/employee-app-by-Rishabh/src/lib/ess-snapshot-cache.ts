import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
  EssAttendance,
  EssAttendanceSummary,
  EssFeedPost,
  EssLeaveBalance,
  EssLeaveRequest,
  EssLeaveType,
  EssMe,
  EssPunchEvent,
  EssPunchPolicy,
  EssStoryTrayAuthor,
  EssWfhRequest,
  HrmsLeaveBalance,
  HrmsProfile,
} from "@/types/api";

const PREFIX = "ess.snapshot.v1.";

/** Soft cap — not a permanent archive. */
export const FEED_SNAPSHOT_POST_CAP = 60;
/** Stories are ephemeral; drop tray rows older than this on read/write. */
export const STORY_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

export type EssWarmScope =
  | "home"
  | "leave"
  | "attendance"
  | "feed"
  | "od"
  | "wfh"
  | "corrections"
  | "personal";

/** Soft TTL: session-warm still skips network only while snapshot is fresh. */
export const ESS_SCOPE_TTL_MS: Record<EssWarmScope, number> = {
  home: 30 * 1000,
  leave: 5 * 60 * 1000,
  // Biometric / HRMS punches can land within ~15–60s; keep attendance fresher.
  attendance: 30 * 1000,
  feed: 2 * 60 * 1000,
  od: 5 * 60 * 1000,
  wfh: 5 * 60 * 1000,
  corrections: 5 * 60 * 1000,
  personal: 10 * 60 * 1000,
};

export type EssHomeSnapshot = {
  attendance: EssAttendance[];
  unreadCount: number;
  savedAt: string;
};

export type EssLeaveSnapshot = {
  types: EssLeaveType[];
  balances: EssLeaveBalance[];
  requests: EssLeaveRequest[];
  hrmsBalances: HrmsLeaveBalance[];
  savedAt: string;
};

export type EssAttendanceSnapshot = {
  attendance: EssAttendance[];
  summary: EssAttendanceSummary | null;
  /** Month key (YYYY-MM) this snapshot was built for. */
  monthKey?: string;
  punchEvents?: EssPunchEvent[];
  policy?: EssPunchPolicy | null;
  savedAt: string;
};

export type EssFeedSnapshot = {
  posts: EssFeedPost[];
  storyAuthors: EssStoryTrayAuthor[];
  savedAt: string;
};

export type EssOnDutyRow = {
  id: string;
  duty_date: string;
  end_date: string | null;
  portion: string;
  duty_location: string | null;
  purpose: string | null;
  reason: string | null;
  status: string;
};

export type EssOdSnapshot = {
  rows: EssOnDutyRow[];
  savedAt: string;
};

export type EssWfhSnapshot = {
  rows: EssWfhRequest[];
  savedAt: string;
};

export type EssCorrectionsSnapshot = {
  attendance: EssAttendance[];
  savedAt: string;
};

export type EssPersonalSnapshot = {
  me: EssMe | null;
  hrms: HrmsProfile | null;
  savedAt: string;
};

/** In-memory: loaded this login session — skip refetch until logout / invalidate. */
const sessionWarm = new Set<string>();
let prefetchInflight: { employeeId: string; promise: Promise<void> } | null =
  null;

function warmKey(
  scope: EssWarmScope,
  employeeId: string,
  detail?: string | null,
) {
  return detail
    ? `${scope}:${employeeId}:${detail}`
    : `${scope}:${employeeId}`;
}

export function isEssScopeWarm(
  scope: EssWarmScope,
  employeeId: string,
  detail?: string | null,
): boolean {
  if (!employeeId) return false;
  return sessionWarm.has(warmKey(scope, employeeId, detail));
}

export function markEssScopeWarm(
  scope: EssWarmScope,
  employeeId: string,
  detail?: string | null,
): void {
  if (!employeeId) return;
  sessionWarm.add(warmKey(scope, employeeId, detail));
}

export function invalidateEssScopeWarm(
  scope: EssWarmScope,
  employeeId: string,
  detail?: string | null,
): void {
  if (!employeeId) return;
  if (detail) {
    sessionWarm.delete(warmKey(scope, employeeId, detail));
    return;
  }
  const prefix = `${scope}:${employeeId}`;
  for (const key of [...sessionWarm]) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      sessionWarm.delete(key);
    }
  }
}

export function clearEssSessionWarm(): void {
  sessionWarm.clear();
  prefetchInflight = null;
}

export function isEssSnapshotWithinTtl(
  savedAt: string | null | undefined,
  ttlMs: number,
): boolean {
  if (!savedAt) return false;
  const ts = Date.parse(savedAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= ttlMs;
}

/**
 * Skip network when this scope was loaded this session and the snapshot
 * is still within its soft TTL. Mutations should invalidate warm first.
 */
export function shouldSkipEssRefetch(
  scope: EssWarmScope,
  employeeId: string,
  savedAt: string | null | undefined,
  detail?: string | null,
): boolean {
  if (!employeeId) return false;
  if (!isEssScopeWarm(scope, employeeId, detail)) return false;
  return isEssSnapshotWithinTtl(savedAt, ESS_SCOPE_TTL_MS[scope]);
}

export function invalidateEssScopes(
  employeeId: string,
  scopes: EssWarmScope[],
): void {
  if (!employeeId) return;
  for (const scope of scopes) {
    invalidateEssScopeWarm(scope, employeeId);
  }
}

function key(scope: string, employeeId: string) {
  return `${PREFIX}${scope}.${employeeId || "anon"}`;
}

async function readJson<T>(storageKey: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeJson(storageKey: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    /* quota / private mode */
  }
}

export async function getHomeSnapshot(employeeId: string) {
  return readJson<EssHomeSnapshot>(key("home", employeeId));
}

export async function setHomeSnapshot(
  employeeId: string,
  data: Omit<EssHomeSnapshot, "savedAt">,
) {
  await writeJson(key("home", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

export async function getLeaveSnapshot(employeeId: string) {
  return readJson<EssLeaveSnapshot>(key("leave", employeeId));
}

export async function setLeaveSnapshot(
  employeeId: string,
  data: Omit<EssLeaveSnapshot, "savedAt">,
) {
  await writeJson(key("leave", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

export async function getAttendanceSnapshot(employeeId: string) {
  return readJson<EssAttendanceSnapshot>(key("attendance", employeeId));
}

export async function setAttendanceSnapshot(
  employeeId: string,
  data: Omit<EssAttendanceSnapshot, "savedAt">,
) {
  await writeJson(key("attendance", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

/** Keep network page first; append older cached posts not in the fresh page. */
export function mergeFeedPosts(
  fresh: EssFeedPost[],
  previous: EssFeedPost[],
  cap = FEED_SNAPSHOT_POST_CAP,
): EssFeedPost[] {
  const seen = new Set<string>();
  const out: EssFeedPost[] = [];
  for (const post of fresh) {
    if (!post?.id || seen.has(post.id)) continue;
    seen.add(post.id);
    out.push(post);
  }
  for (const post of previous) {
    if (out.length >= cap) break;
    if (!post?.id || seen.has(post.id)) continue;
    seen.add(post.id);
    out.push(post);
  }
  return out.slice(0, cap);
}

export function filterFreshStoryAuthors(
  authors: EssStoryTrayAuthor[],
  nowMs = Date.now(),
): EssStoryTrayAuthor[] {
  const cutoff = nowMs - STORY_SNAPSHOT_TTL_MS;
  return authors.filter((author) => {
    const ts = Date.parse(author.latest_published_at);
    return Number.isFinite(ts) && ts >= cutoff;
  });
}

export async function getFeedSnapshot(employeeId: string) {
  const snap = await readJson<EssFeedSnapshot>(key("feed", employeeId));
  if (!snap) return null;
  return {
    ...snap,
    posts: Array.isArray(snap.posts)
      ? snap.posts.slice(0, FEED_SNAPSHOT_POST_CAP)
      : [],
    storyAuthors: filterFreshStoryAuthors(
      Array.isArray(snap.storyAuthors) ? snap.storyAuthors : [],
    ),
  } satisfies EssFeedSnapshot;
}

export async function setFeedSnapshot(
  employeeId: string,
  data: Omit<EssFeedSnapshot, "savedAt">,
) {
  await writeJson(key("feed", employeeId), {
    posts: mergeFeedPosts(data.posts, [], FEED_SNAPSHOT_POST_CAP),
    storyAuthors: filterFreshStoryAuthors(data.storyAuthors),
    savedAt: new Date().toISOString(),
  } satisfies EssFeedSnapshot);
}

export async function getOdSnapshot(employeeId: string) {
  return readJson<EssOdSnapshot>(key("od", employeeId));
}

export async function setOdSnapshot(
  employeeId: string,
  data: Omit<EssOdSnapshot, "savedAt">,
) {
  await writeJson(key("od", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

export async function getWfhSnapshot(employeeId: string) {
  return readJson<EssWfhSnapshot>(key("wfh", employeeId));
}

export async function setWfhSnapshot(
  employeeId: string,
  data: Omit<EssWfhSnapshot, "savedAt">,
) {
  await writeJson(key("wfh", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

export async function getCorrectionsSnapshot(employeeId: string) {
  return readJson<EssCorrectionsSnapshot>(key("corrections", employeeId));
}

export async function setCorrectionsSnapshot(
  employeeId: string,
  data: Omit<EssCorrectionsSnapshot, "savedAt">,
) {
  await writeJson(key("corrections", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

export async function getPersonalSnapshot(employeeId: string) {
  return readJson<EssPersonalSnapshot>(key("personal", employeeId));
}

export async function setPersonalSnapshot(
  employeeId: string,
  data: Omit<EssPersonalSnapshot, "savedAt">,
) {
  await writeJson(key("personal", employeeId), {
    ...data,
    savedAt: new Date().toISOString(),
  });
}

/** Drop local snapshots + session warm for this employee (call on sign-out). */
export async function clearEssSnapshots(employeeId: string): Promise<void> {
  clearEssSessionWarm();
  if (!employeeId) return;
  try {
    await AsyncStorage.multiRemove([
      key("home", employeeId),
      key("leave", employeeId),
      key("attendance", employeeId),
      key("feed", employeeId),
      key("od", employeeId),
      key("wfh", employeeId),
      key("corrections", employeeId),
      key("personal", employeeId),
    ]);
  } catch {
    /* ignore */
  }
}

function monthBoundsFromDate(d = new Date()) {
  const year = d.getFullYear();
  const month = d.getMonth();
  const from = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const to = `${year}-${String(month + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from, to, monthKey: from.slice(0, 7) };
}

/**
 * Deduped warm used by boot + splash. Safe to await multiple times —
 * concurrent callers share one in-flight Promise.
 */
export function ensureEssPrefetch(employeeId: string): Promise<void> {
  if (!employeeId) return Promise.resolve();
  if (
    prefetchInflight &&
    prefetchInflight.employeeId === employeeId
  ) {
    return prefetchInflight.promise;
  }
  const promise = prefetchEssSnapshots(employeeId).finally(() => {
    /* keep resolved promise for later awaits this session */
  });
  prefetchInflight = { employeeId, promise };
  return promise;
}

/** Warm local snapshot right after login / during splash so first paint is instant. */
export async function prefetchEssSnapshots(employeeId: string): Promise<void> {
  if (!employeeId) return;
  const { essService } = await import("@/services/ess-service");
  const { from, to, monthKey } = monthBoundsFromDate();
  try {
    const [
      att,
      unread,
      types,
      balances,
      requests,
      summary,
      policy,
      punchEv,
      feed,
      tray,
    ] = await Promise.all([
      essService.attendance(from, to),
      essService.notificationUnreadCount(),
      essService.leaveTypes(),
      essService.leaveBalances(),
      essService.leaveRequests(),
      essService.attendanceSummary(monthKey),
      essService.punchPolicy().catch(() => ({ data: null as EssPunchPolicy | null })),
      essService
        .punchEvents(from, to)
        .catch(() => ({ data: [] as EssPunchEvent[] })),
      essService.feedPosts({ limit: 30 }),
      essService.storyTray(),
    ]);
    const attendance = (att.data ?? []).filter(
      (row) => row.attendance_date >= from && row.attendance_date <= to,
    );
    const punchEvents = punchEv.data ?? [];
    const policyData = policy.data ?? null;
    const leaveTypes = types.data ?? [];
    const leaveBalances = balances.data ?? [];
    const leaveRequests = requests.data ?? [];
    const prevFeed = await getFeedSnapshot(employeeId);
    await Promise.all([
      setHomeSnapshot(employeeId, {
        attendance,
        unreadCount: unread.data?.unread_count ?? 0,
      }),
      setAttendanceSnapshot(employeeId, {
        attendance,
        summary: summary.data ?? null,
        monthKey,
        punchEvents,
        policy: policyData,
      }),
      setLeaveSnapshot(employeeId, {
        types: leaveTypes,
        balances: leaveBalances,
        requests: leaveRequests,
        hrmsBalances: [],
      }),
      setFeedSnapshot(employeeId, {
        posts: mergeFeedPosts(feed.data ?? [], prevFeed?.posts ?? []),
        storyAuthors: tray.data ?? [],
      }),
    ]);
    markEssScopeWarm("home", employeeId);
    markEssScopeWarm("attendance", employeeId, monthKey);
    markEssScopeWarm("leave", employeeId);
    markEssScopeWarm("feed", employeeId);

    // HRMS is not on the splash hot path. Leave tab / Personal Sync fetch it
    // only when ERP balances are empty or the user forces refresh.
  } catch {
    /* keep prior cache */
  }
}
