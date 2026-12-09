import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { SubHeader } from "@/components/AppHeader";
import { FeedCommentsSheet } from "@/components/feed/FeedCommentsSheet";
import { FeedLikesSheet } from "@/components/feed/FeedLikesSheet";
import { FeedPostCard } from "@/components/feed/FeedPostCard";
import { FeedThumb } from "@/components/feed/FeedThumb";
import { StoryViewer } from "@/components/feed/StoryViewer";
import { IconClose } from "@/components/icons";
import {
  AppModal,
  Avatar,
  EmptyState,
  ErrorBox,
  Screen,
} from "@/components/ui";
import { useEmployeeProfilePhotoUri } from "@/hooks/use-employee-profile-photo";
import { compressImageForUpload } from "@/lib/compress-media";
import { resolveFeedMediaUri } from "@/lib/feed-media";
import {
  normalizeFeedMediaFileName,
  readLocalMediaAsBase64,
} from "@/lib/media-base64";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors } from "@/theme/colors";
import type {
  EssFeedAuthorProfile,
  EssFeedPost,
  EssStoryHighlight,
  EssStoryItem,
  EssStoryTrayAuthor,
} from "@/types/api";

const COLS = 3;
const GAP = 1;

export default function FeedAuthorProfileScreen() {
  const router = useRouter();
  const { employeeId } = useLocalSearchParams<{ employeeId: string }>();
  const [profile, setProfile] = useState<EssFeedAuthorProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const [activePost, setActivePost] = useState<EssFeedPost | null>(null);
  const [commentPost, setCommentPost] = useState<EssFeedPost | null>(null);
  const [likesPost, setLikesPost] = useState<EssFeedPost | null>(null);
  const [highlights, setHighlights] = useState<EssStoryHighlight[]>([]);
  const [coverUris, setCoverUris] = useState<Record<string, string>>({});
  const [highlightItems, setHighlightItems] = useState<EssStoryItem[] | null>(
    null,
  );
  const [highlightTitle, setHighlightTitle] = useState<string>("");
  const [highlightAuthor, setHighlightAuthor] =
    useState<EssStoryTrayAuthor | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const cell = gridWidth
    ? Math.floor((gridWidth - GAP * (COLS - 1)) / COLS)
    : 0;

  const profilePhotoUri = useEmployeeProfilePhotoUri({
    employeeId: profile?.employee_id ?? employeeId,
    hasPhoto: profile?.has_profile_photo,
    photoUrl: profile?.profile_photo_url,
    updatedAt: profile?.profile_photo_updated_at,
  });

  async function pickSocialPhoto() {
    if (!profile?.is_me || uploadingPhoto) return;
    setError(null);
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(
        "Permission needed",
        "Allow photo library access to set your iConnect+ profile picture.",
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.92,
      exif: false,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    let localUri = asset.uri;
    let fileName = normalizeFeedMediaFileName(
      asset.fileName ?? `avatar-${Date.now()}.jpg`,
      "image",
    );
    try {
      const compressed = await compressImageForUpload(
        asset.uri,
        fileName,
        "feed",
        { width: asset.width, height: asset.height },
      );
      localUri = compressed.uri;
      fileName = compressed.fileName;
    } catch {
      // Keep picker output if compress fails.
    }
    setUploadingPhoto(true);
    try {
      const image_base64 = await readLocalMediaAsBase64(localUri);
      const res = await essService.uploadSocialPhoto({
        image_base64,
        file_name: fileName,
      });
      const updatedAt =
        res.data?.social_photo_updated_at ?? new Date().toISOString();
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              has_profile_photo: true,
              profile_photo_url: `/ess/employees/${prev.employee_id}/photo`,
              profile_photo_updated_at: updatedAt,
            }
          : prev,
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not update profile picture",
      );
    } finally {
      setUploadingPhoto(false);
    }
  }

  const load = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    setError(null);
    try {
      const [profileRes, highlightsRes] = await Promise.all([
        essService.feedAuthorProfile(employeeId, { limit: 48 }),
        essService.highlightsByAuthor(employeeId).catch(() => ({ data: [] })),
      ]);
      setProfile(profileRes.data ?? null);
      const hl = highlightsRes.data ?? [];
      setHighlights(hl);
      const nextCovers: Record<string, string> = {};
      await Promise.all(
        hl.map(async (h) => {
          if (!h.cover_url || !h.cover_story_id) return;
          try {
            nextCovers[h.id] = await resolveFeedMediaUri(
              h.cover_url,
              `hl-cover-${h.cover_story_id}`,
            );
          } catch {
            // Cover is optional chrome.
          }
        }),
      );
      setCoverUris(nextCovers);
    } catch (err) {
      setProfile(null);
      setHighlights([]);
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not load iConnect+ profile",
      );
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const posts = profile?.posts ?? [];

  const rows = useMemo(() => {
    const out: EssFeedPost[][] = [];
    for (let i = 0; i < posts.length; i += COLS) {
      out.push(posts.slice(i, i + COLS));
    }
    return out;
  }, [posts]);

  async function openHighlight(h: EssStoryHighlight) {
    if (!profile) return;
    try {
      const res = await essService.highlightItems(h.id);
      const rows = res.data ?? [];
      if (!rows.length) return;
      setHighlightTitle(h.title);
      setHighlightItems(rows);
      setHighlightAuthor({
        author_employee_id: profile.employee_id,
        author_name: profile.display_name,
        author_employee_code: profile.employee_code,
        is_me: profile.is_me,
        has_unseen: false,
        story_count: rows.length,
        latest_published_at: rows[0]?.published_at ?? new Date().toISOString(),
      });
    } catch {
      // Keep profile usable if highlight media fails.
    }
  }

  async function onLike(post: EssFeedPost) {
    const apply = (list: EssFeedPost[], next: EssFeedPost) =>
      list.map((p) => (p.id === next.id ? next : p));

    setProfile((prev) =>
      prev
        ? {
            ...prev,
            posts: apply(
              prev.posts,
              {
                ...post,
                liked_by_me: !post.liked_by_me,
                like_count: Math.max(
                  0,
                  post.like_count + (post.liked_by_me ? -1 : 1),
                ),
              },
            ),
          }
        : prev,
    );
    setActivePost((prev) =>
      prev && prev.id === post.id
        ? {
            ...prev,
            liked_by_me: !prev.liked_by_me,
            like_count: Math.max(
              0,
              prev.like_count + (prev.liked_by_me ? -1 : 1),
            ),
          }
        : prev,
    );
    try {
      const res = await essService.toggleFeedLike(post.id);
      if (res.data) {
        setProfile((prev) =>
          prev ? { ...prev, posts: apply(prev.posts, res.data!) } : prev,
        );
        setActivePost((prev) =>
          prev && prev.id === res.data!.id ? res.data! : prev,
        );
      }
    } catch {
      setProfile((prev) =>
        prev ? { ...prev, posts: apply(prev.posts, post) } : prev,
      );
      setActivePost((prev) => (prev && prev.id === post.id ? post : prev));
    }
  }

  function onCommentAdded(postId: string) {
    setProfile((prev) =>
      prev
        ? {
            ...prev,
            posts: prev.posts.map((p) =>
              p.id === postId
                ? { ...p, comment_count: p.comment_count + 1 }
                : p,
            ),
          }
        : prev,
    );
    setActivePost((prev) =>
      prev && prev.id === postId
        ? { ...prev, comment_count: prev.comment_count + 1 }
        : prev,
    );
  }

  return (
    <Screen
      header={
        <SubHeader
          title={profile?.display_name || "iConnect+ Profile"}
          onBack={() => {
            if (router.canGoBack()) router.back();
            else router.replace("/(tabs)/profile");
          }}
        />
      }
      contentStyle={styles.content}
      animateEntrance={false}
    >
      {loading && !profile ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : error && !profile ? (
        <ErrorBox>{error}</ErrorBox>
      ) : profile ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scroll}
        >
          <View style={styles.headerRow}>
            {profile.is_me ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Change iConnect+ profile picture"
                onPress={() => void pickSocialPhoto()}
                disabled={uploadingPhoto}
                style={({ pressed }) => [
                  styles.avatarPress,
                  pressed && styles.pressed,
                ]}
              >
                <Avatar
                  name={profile.display_name}
                  size="xl"
                  ring
                  uri={profilePhotoUri}
                  mirrorSelfie={false}
                />
                <View style={styles.avatarBadge}>
                  {uploadingPhoto ? (
                    <ActivityIndicator size="small" color={colors.onPrimary} />
                  ) : (
                    <Text style={styles.avatarBadgeText}>
                      {profile.has_profile_photo ? "Edit" : "Add"}
                    </Text>
                  )}
                </View>
              </Pressable>
            ) : (
              <Avatar
                name={profile.display_name}
                size="xl"
                ring
                uri={profilePhotoUri}
                mirrorSelfie={false}
              />
            )}
            <View style={styles.statsRow}>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{profile.post_count}</Text>
                <Text style={styles.statLabel}>posts</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{highlights.length}</Text>
                <Text style={styles.statLabel}>highlights</Text>
              </View>
            </View>
          </View>

          {highlights.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.highlightsRow}
            >
              {highlights.map((h) => (
                <Pressable
                  key={h.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Open highlight ${h.title}`}
                  onPress={() => void openHighlight(h)}
                  style={({ pressed }) => [
                    styles.highlightChip,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.highlightRing}>
                    {coverUris[h.id] ? (
                      <Image
                        source={{ uri: coverUris[h.id] }}
                        style={styles.highlightCover}
                      />
                    ) : (
                      <View style={styles.highlightFallback}>
                        <Text style={styles.highlightLetter}>
                          {(h.title || "?").slice(0, 1).toUpperCase()}
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.highlightTitle} numberOfLines={1}>
                    {h.title}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : profile.is_me ? (
            <Text style={styles.highlightHint}>
              After you post a story, tap Highlight to keep it here.
            </Text>
          ) : null}

          <View style={styles.tabs}>
            <View style={[styles.tab, styles.tabActive]}>
              <Text style={styles.tabTextActive}>Posts</Text>
            </View>
          </View>

          {posts.length === 0 ? (
            <EmptyState
              title={profile.is_me ? "Share your first post" : "No posts yet"}
              description={
                profile.is_me
                  ? "Photos and short videos you publish on Feed appear here."
                  : "This colleague has not published any feed posts yet."
              }
            />
          ) : (
            <View
              style={styles.grid}
              onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)}
            >
              {cell > 0
                ? rows.map((row, rowIdx) => (
                    <View key={`row-${rowIdx}`} style={styles.gridRow}>
                      {row.map((post) => {
                        const media = [...post.media].sort(
                          (a, b) => a.sort_order - b.sort_order,
                        );
                        const cover = media[0];
                        return (
                          <Pressable
                            key={post.id}
                            accessibilityRole="button"
                            accessibilityLabel={`Open post by ${post.author_name}`}
                            onPress={() => setActivePost(post)}
                            style={({ pressed }) => [
                              styles.cell,
                              { width: cell, height: cell },
                              pressed && styles.pressed,
                            ]}
                          >
                            <FeedThumb
                              item={cover}
                              multi={media.length > 1}
                              style={{ width: cell, height: cell }}
                            />
                          </Pressable>
                        );
                      })}
                      {row.length < COLS
                        ? Array.from({ length: COLS - row.length }).map(
                            (_, i) => (
                              <View
                                key={`pad-${rowIdx}-${i}`}
                                style={{ width: cell, height: cell }}
                              />
                            ),
                          )
                        : null}
                    </View>
                  ))
                : null}
            </View>
          )}
        </ScrollView>
      ) : null}

      <AppModal
        visible={Boolean(activePost)}
        animationType="slide"
        onRequestClose={() => setActivePost(null)}
      >
        <View style={styles.modal}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Post</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close post"
              onPress={() => setActivePost(null)}
              hitSlop={10}
              style={styles.modalClose}
            >
              <IconClose size={18} color={colors.onSurface} />
            </Pressable>
          </View>
          {activePost ? (
            <ScrollView>
              <FeedPostCard
                post={activePost}
                onLike={onLike}
                onOpenLikes={setLikesPost}
                onOpenComments={setCommentPost}
                linkToAuthorProfile={false}
              />
            </ScrollView>
          ) : null}
        </View>
      </AppModal>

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

      <StoryViewer
        author={highlightAuthor}
        items={highlightItems}
        headerTitle={highlightTitle}
        visible={Boolean(highlightItems?.length)}
        onClose={() => {
          setHighlightItems(null);
          setHighlightAuthor(null);
          setHighlightTitle("");
        }}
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
  },
  scroll: { paddingBottom: 32 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 28,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },
  avatarPress: { position: "relative" },
  avatarBadge: {
    position: "absolute",
    right: 2,
    bottom: 2,
    minWidth: 36,
    height: 24,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.onPrimary,
  },
  statsRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
  },
  stat: { alignItems: "center", minWidth: 64 },
  statValue: {
    fontSize: 22,
    fontWeight: "700",
    color: colors.onSurface,
  },
  statLabel: {
    fontSize: 13,
    color: colors.onSurfaceVariant,
    marginTop: 2,
  },
  highlightsRow: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    gap: 14,
  },
  highlightChip: {
    width: 72,
    alignItems: "center",
    gap: 6,
  },
  highlightRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 1.5,
    borderColor: colors.outlineVariant,
    alignItems: "center",
    justifyContent: "center",
    padding: 2,
  },
  highlightCover: {
    width: "100%",
    height: "100%",
    borderRadius: 30,
    backgroundColor: colors.surfaceLow,
  },
  highlightFallback: {
    width: "100%",
    height: "100%",
    borderRadius: 30,
    backgroundColor: colors.primaryFixed,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightLetter: {
    fontSize: 20,
    fontWeight: "700",
    color: colors.primary,
  },
  highlightTitle: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.onSurface,
    maxWidth: 72,
    textAlign: "center",
  },
  highlightHint: {
    marginHorizontal: 16,
    marginBottom: 10,
    fontSize: 12,
    color: colors.onSurfaceVariant,
    lineHeight: 17,
  },
  tabs: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    flexDirection: "row",
    justifyContent: "center",
  },
  tab: {
    paddingVertical: 10,
    paddingHorizontal: 18,
  },
  tabActive: {
    borderBottomWidth: 2,
    borderBottomColor: colors.onSurface,
  },
  tabTextActive: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.onSurface,
  },
  grid: { marginTop: 1 },
  gridRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: GAP,
  },
  cell: { backgroundColor: colors.surfaceLow },
  pressed: { opacity: 0.85 },
  modal: {
    flex: 1,
    backgroundColor: colors.background,
    paddingTop: 12,
  },
  modalHeader: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.outlineVariant,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.onSurface,
  },
  modalClose: {
    position: "absolute",
    right: 14,
    top: 8,
    padding: 6,
  },
});
