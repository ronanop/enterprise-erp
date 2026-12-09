import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FeedCommentsSheet } from "@/components/feed/FeedCommentsSheet";
import { FeedComposer } from "@/components/feed/FeedComposer";
import { FeedHeader } from "@/components/feed/FeedHeader";
import { FeedLikesSheet } from "@/components/feed/FeedLikesSheet";
import { FeedPostCard } from "@/components/feed/FeedPostCard";
import { HighlightPromptSheet } from "@/components/feed/HighlightPromptSheet";
import { StoriesTray } from "@/components/feed/StoriesTray";
import { StoryComposer } from "@/components/feed/StoryComposer";
import { StoryViewer } from "@/components/feed/StoryViewer";
import { useFeedPullRefresh } from "@/components/feed/useFeedPullRefresh";
import { IconFeed } from "@/components/icons";
import { Button, EmptyState, Screen } from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { getBlockedAuthorIds } from "@/lib/feed-safety";
import {
  getFeedSnapshot,
  mergeFeedPosts,
  setFeedSnapshot,
} from "@/lib/ess-snapshot-cache";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors } from "@/theme/colors";
import { TAB_CLEARANCE } from "@/theme/tokens";
import type { EssFeedPost, EssStoryTrayAuthor } from "@/types/api";

export default function FeedScreen() {
  const insets = useSafeAreaInsets();
  const { me } = useAuth();
  const employeeId = me?.employee_id ?? "";
  const postsRef = useRef<EssFeedPost[]>([]);
  const storyAuthorsRef = useRef<EssStoryTrayAuthor[]>([]);
  const [posts, setPosts] = useState<EssFeedPost[]>([]);
  const [blockedAuthors, setBlockedAuthors] = useState<Set<string>>(new Set());
  const [storyAuthors, setStoryAuthors] = useState<EssStoryTrayAuthor[]>([]);
  const [loading, setLoading] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [storyComposerOpen, setStoryComposerOpen] = useState(false);
  const [commentPost, setCommentPost] = useState<EssFeedPost | null>(null);
  const [likesPost, setLikesPost] = useState<EssFeedPost | null>(null);
  const [viewerAuthor, setViewerAuthor] = useState<EssStoryTrayAuthor | null>(
    null,
  );
  const [highlightStoryId, setHighlightStoryId] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const listShellRef = useRef<unknown>(null);
  const listBottomPad = TAB_CLEARANCE + Math.max(0, insets.bottom);

  useEffect(() => {
    postsRef.current = posts;
  }, [posts]);

  useEffect(() => {
    storyAuthorsRef.current = storyAuthors;
  }, [storyAuthors]);

  const persistFeed = useCallback(
    (nextPosts: EssFeedPost[], nextStories: EssStoryTrayAuthor[]) => {
      if (!employeeId) return;
      void setFeedSnapshot(employeeId, {
        posts: nextPosts,
        storyAuthors: nextStories,
      });
    },
    [employeeId],
  );

  const loadBlocked = useCallback(async () => {
    const ids = await getBlockedAuthorIds();
    setBlockedAuthors(new Set(ids));
  }, []);

  const loadStories = useCallback(async () => {
    try {
      const res = await essService.storyTray();
      const next = res.data ?? [];
      setStoryAuthors(next);
      persistFeed(postsRef.current, next);
      return next;
    } catch {
      // Tray is optional chrome — keep last known authors on failure.
      return null;
    }
  }, [persistFeed]);

  const applyNetworkFeed = useCallback(
    async (opts?: { soft?: boolean }) => {
      if (!opts?.soft && postsRef.current.length === 0) setLoading(true);
      setError(null);
      try {
        const [feedRes, stories] = await Promise.all([
          essService.feedPosts({ limit: 30 }),
          loadStories(),
          loadBlocked(),
        ]);
        const merged = mergeFeedPosts(feedRes.data ?? [], postsRef.current);
        setPosts(merged);
        persistFeed(merged, stories ?? storyAuthorsRef.current);
      } catch (err) {
        // Keep snapshot on screen if we already hydrated.
        if (postsRef.current.length === 0) {
          setError(
            err instanceof ApiClientError
              ? err.message
              : "Could not load the feed",
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [loadStories, loadBlocked, persistFeed],
  );

  const refreshPosts = useCallback(async () => {
    setError(null);
    const [feedRes, stories] = await Promise.all([
      essService.feedPosts({ limit: 30 }),
      loadStories(),
      loadBlocked(),
    ]);
    const merged = mergeFeedPosts(feedRes.data ?? [], postsRef.current);
    setPosts(merged);
    persistFeed(merged, stories ?? storyAuthorsRef.current);
  }, [loadStories, loadBlocked, persistFeed]);

  const visiblePosts = useMemo(
    () =>
      posts.filter((p) => !blockedAuthors.has(p.author_employee_id)),
    [posts, blockedAuthors],
  );

  const visibleStoryAuthors = useMemo(
    () =>
      storyAuthors.filter((a) => !blockedAuthors.has(a.author_employee_id)),
    [storyAuthors, blockedAuthors],
  );

  function onAuthorBlocked(authorEmployeeId: string) {
    setBlockedAuthors((prev) => {
      const next = new Set(prev);
      next.add(authorEmployeeId);
      return next;
    });
  }

  const pull = useFeedPullRefresh({
    onRefresh: refreshPosts,
    webHostRef: listShellRef,
  });

  // Instant open from last snapshot, then background refresh.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (employeeId) {
        const cached = await getFeedSnapshot(employeeId);
        if (!cancelled && cached && cached.posts.length > 0) {
          setPosts(cached.posts);
          setStoryAuthors(cached.storyAuthors);
          setLoading(false);
        }
      }
      if (!cancelled) setHydrated(true);
      if (!cancelled) await applyNetworkFeed({ soft: true });
    })();
    return () => {
      cancelled = true;
    };
    // Re-run when signed-in employee changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId]);

  const loadUnread = useCallback(async () => {
    try {
      const res = await essService.notificationUnreadCount();
      setUnreadCount(res.data?.unread_count ?? 0);
    } catch {
      // Keep last known count if the badge poll fails.
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadUnread();
      if (hydrated) void loadStories();
    }, [loadUnread, loadStories, hydrated]),
  );

  async function onLike(post: EssFeedPost) {
    setPosts((prev) =>
      prev.map((p) =>
        p.id === post.id
          ? {
              ...p,
              liked_by_me: !p.liked_by_me,
              like_count: Math.max(
                0,
                p.like_count + (p.liked_by_me ? -1 : 1),
              ),
            }
          : p,
      ),
    );
    try {
      const res = await essService.toggleFeedLike(post.id);
      if (res.data) {
        setPosts((prev) =>
          prev.map((p) => (p.id === post.id ? res.data! : p)),
        );
      }
    } catch {
      setPosts((prev) =>
        prev.map((p) => (p.id === post.id ? post : p)),
      );
    }
  }

  function onCommentAdded(postId: string) {
    setPosts((prev) =>
      prev.map((p) =>
        p.id === postId ? { ...p, comment_count: p.comment_count + 1 } : p,
      ),
    );
  }

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    pull.onScrollOffset(e.nativeEvent.contentOffset.y);
  }

  const showWebPullHint =
    Platform.OS === "web" && (pull.webPull > 0 || pull.refreshing);

  return (
    <Screen
      header={
        <FeedHeader
          onCreate={() => setComposerOpen(true)}
          unreadCount={unreadCount}
        />
      }
      animateEntrance={false}
      contentStyle={styles.content}
    >
      {loading && !posts.length ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <View
          ref={(node) => {
            listShellRef.current = node;
          }}
          style={styles.listShell}
          // Web/PWA pull-to-refresh listeners attach via webHostRef (capture).
        >
          {showWebPullHint ? (
            <View
              style={[
                styles.webPull,
                {
                  height: pull.refreshing
                    ? 56
                    : Math.max(28, pull.webPull * 0.85),
                },
              ]}
            >
              <ActivityIndicator
                size="small"
                color={colors.primary}
                style={{
                  opacity: pull.refreshing
                    ? 1
                    : 0.35 + pull.webPullProgress * 0.65,
                  transform: [
                    {
                      scale: pull.refreshing
                        ? 1
                        : 0.55 + pull.webPullProgress * 0.45,
                    },
                  ],
                }}
              />
            </View>
          ) : null}

          <FlatList
            style={styles.list}
            data={visiblePosts}
            keyExtractor={(item) => item.id}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            decelerationRate="normal"
            scrollEventThrottle={16}
            onScroll={onScroll}
            bounces
            alwaysBounceVertical
            overScrollMode="auto"
            removeClippedSubviews={Platform.OS !== "web"}
            windowSize={7}
            maxToRenderPerBatch={4}
            updateCellsBatchingPeriod={50}
            initialNumToRender={3}
            refreshControl={
              Platform.OS === "web" ? undefined : (
                <RefreshControl
                  refreshing={pull.refreshing}
                  onRefresh={() => void pull.runRefresh()}
                  tintColor={colors.primary}
                  colors={[colors.primary]}
                  progressBackgroundColor={colors.surfaceLowest}
                  title={Platform.OS === "ios" ? "Pull to refresh" : undefined}
                  titleColor={colors.onSurfaceVariant}
                />
              )
            }
            contentContainerStyle={
              visiblePosts.length
                ? [styles.listContent, { paddingBottom: listBottomPad }]
                : [styles.listEmpty, { paddingBottom: listBottomPad }]
            }
            ListHeaderComponent={
              <View>
                <StoriesTray
                  authors={visibleStoryAuthors}
                  onOpenAuthor={setViewerAuthor}
                  onAddStory={() => setStoryComposerOpen(true)}
                />
                {error ? <Text style={styles.error}>{error}</Text> : null}
              </View>
            }
            ListEmptyComponent={
              <View style={styles.emptyBody}>
                <EmptyState
                  title="Start the conversation"
                  description="Share a photo or short video with your team. Up to 10 photos or one 60s video."
                  icon={<IconFeed size={28} color={colors.primary} />}
                  action={
                    <Button
                      title="Create post"
                      onPress={() => setComposerOpen(true)}
                    />
                  }
                />
              </View>
            }
            renderItem={({ item }) => (
              <FeedPostCard
                post={item}
                onLike={onLike}
                onOpenLikes={setLikesPost}
                onOpenComments={setCommentPost}
                onAuthorBlocked={onAuthorBlocked}
              />
            )}
          />
        </View>
      )}

      <FeedComposer
        visible={composerOpen}
        onClose={() => setComposerOpen(false)}
        onPublished={() => void pull.runRefresh()}
      />
      <StoryComposer
        visible={storyComposerOpen}
        onClose={() => setStoryComposerOpen(false)}
        onPublished={(storyId) => {
          void loadStories();
          if (storyId) setHighlightStoryId(storyId);
        }}
      />
      <StoryViewer
        author={viewerAuthor}
        visible={Boolean(viewerAuthor)}
        externalPaused={Boolean(highlightStoryId)}
        onClose={() => {
          setViewerAuthor(null);
          void loadStories();
        }}
        onRequestHighlight={(storyId) => setHighlightStoryId(storyId)}
        onFinishedAuthor={() => {
          if (!viewerAuthor) return;
          const idx = visibleStoryAuthors.findIndex(
            (a) => a.author_employee_id === viewerAuthor.author_employee_id,
          );
          const next =
            idx >= 0 && idx + 1 < visibleStoryAuthors.length
              ? visibleStoryAuthors[idx + 1]
              : null;
          if (next) setViewerAuthor(next);
          else {
            setViewerAuthor(null);
            void loadStories();
          }
        }}
      />
      <HighlightPromptSheet
        storyId={highlightStoryId}
        visible={Boolean(highlightStoryId)}
        onClose={() => setHighlightStoryId(null)}
      />
      <FeedCommentsSheet
        post={commentPost}
        visible={Boolean(commentPost)}
        onClose={() => setCommentPost(null)}
        onCommentAdded={onCommentAdded}
      />
      <FeedLikesSheet
        post={likesPost}
        visible={Boolean(likesPost)}
        onClose={() => setLikesPost(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
    flex: 1,
    minHeight: 0,
  },
  listShell: {
    flex: 1,
    minHeight: 0,
    ...Platform.select({
      web: { touchAction: "pan-y" } as object,
      default: {},
    }),
  },
  list: { flex: 1 },
  listContent: { flexGrow: 1 },
  // Keep stories pinned under the header — do not vertically center the
  // whole FlatList content (that was pushing the tray mid-screen).
  listEmpty: { flexGrow: 1, paddingHorizontal: 0 },
  emptyBody: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    minHeight: 220,
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  webPull: {
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 8,
    overflow: "hidden",
  },
  error: {
    color: colors.error,
    fontSize: 13,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
});
