import { useRef, useState } from "react";
import {
  Animated,
  Easing,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { Avatar } from "@/components/ui";
import { FeedMedia } from "@/components/feed/FeedMedia";
import { FeedPostMenu } from "@/components/feed/FeedPostMenu";
import { IconComment, IconHeart, IconMore } from "@/components/icons";
import { useEmployeeProfilePhotoUri } from "@/hooks/use-employee-profile-photo";
import { aspectToStyle } from "@/lib/feed-media";
import { colors, radii } from "@/theme/colors";
import { formatRelativeShort } from "@/utils/datetime";
import type { EssFeedPost } from "@/types/api";

type Props = {
  post: EssFeedPost;
  onLike: (post: EssFeedPost) => void;
  onOpenLikes: (post: EssFeedPost) => void;
  onOpenComments: (post: EssFeedPost) => void;
  onAuthorBlocked?: (authorEmployeeId: string) => void;
  /** When false, author name/avatar are not tappable (e.g. already on profile). */
  linkToAuthorProfile?: boolean;
};

export function FeedPostCard({
  post,
  onLike,
  onOpenLikes,
  onOpenComments,
  onAuthorBlocked,
  linkToAuthorProfile = true,
}: Props) {
  const router = useRouter();
  const [page, setPage] = useState(0);
  const [width, setWidth] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const heartOpacity = useRef(new Animated.Value(0)).current;
  const heartScale = useRef(new Animated.Value(0.35)).current;
  const authorPhotoUri = useEmployeeProfilePhotoUri({
    employeeId: post.author_employee_id,
    hasPhoto: post.author_has_profile_photo,
    photoUrl: post.author_profile_photo_url,
    updatedAt: post.author_profile_photo_updated_at,
  });
  const aspect = aspectToStyle(post.aspect_ratio);
  const media = [...(post.media ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order,
  );

  function onScrollEnd(e: NativeSyntheticEvent<NativeScrollEvent>) {
    if (!width) return;
    const next = Math.round(e.nativeEvent.contentOffset.x / width);
    setPage(next);
  }

  function playSoftHeart() {
    heartOpacity.stopAnimation();
    heartScale.stopAnimation();
    heartOpacity.setValue(0);
    heartScale.setValue(0.35);
    Animated.parallel([
      Animated.sequence([
        Animated.spring(heartScale, {
          toValue: 1.18,
          friction: 4.2,
          tension: 140,
          useNativeDriver: true,
        }),
        Animated.timing(heartScale, {
          toValue: 1,
          duration: 140,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
      Animated.sequence([
        Animated.timing(heartOpacity, {
          toValue: 1,
          duration: 90,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.delay(380),
        Animated.timing(heartOpacity, {
          toValue: 0,
          duration: 320,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    ]).start();
  }

  function onDoubleTapLike() {
    playSoftHeart();
    // Instagram: double-tap only likes (does not unlike).
    if (!post.liked_by_me) onLike(post);
  }

  const metaParts = [
    post.published_at ? formatRelativeShort(post.published_at) : null,
    post.status === "processing" ? "Processing" : null,
  ].filter(Boolean);

  return (
    <View
      style={styles.card}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <View style={styles.header}>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${post.author_name} iConnect+ profile`}
          disabled={!linkToAuthorProfile}
          onPress={() => {
            if (!linkToAuthorProfile || !post.author_employee_id) return;
            router.push({
              pathname: "/feed-profile/[employeeId]",
              params: { employeeId: post.author_employee_id },
            } as never);
          }}
          style={({ pressed }) => [
            styles.authorHit,
            pressed && linkToAuthorProfile && styles.pressed,
          ]}
        >
          <Avatar
            name={post.author_name}
            size="sm"
            uri={authorPhotoUri}
            mirrorSelfie={false}
          />
          <View style={styles.headerText}>
            <Text style={styles.name} numberOfLines={1}>
              {post.author_name}
            </Text>
            {metaParts.length ? (
              <Text style={styles.meta} numberOfLines={1}>
                {metaParts.join(" · ")}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Post options"
          onPress={() => setMenuOpen(true)}
          style={({ pressed }) => [styles.moreBtn, pressed && styles.pressed]}
          hitSlop={8}
        >
          <IconMore size={20} color={colors.onSurfaceVariant} />
        </Pressable>
      </View>

      <View style={styles.mediaWrap}>
        {media.length <= 1 ? (
          media[0] ? (
            <FeedMedia
              item={media[0]}
              aspectStyle={aspect}
              onDoubleTap={onDoubleTapLike}
            />
          ) : null
        ) : (
          <View>
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={onScrollEnd}
              decelerationRate="fast"
            >
              {media.map((m) => (
                <View key={m.id} style={{ width: width || undefined }}>
                  <FeedMedia
                    item={m}
                    aspectStyle={aspect}
                    onDoubleTap={onDoubleTapLike}
                  />
                </View>
              ))}
            </ScrollView>
            <View style={styles.dots}>
              {media.map((m, i) => (
                <View
                  key={m.id}
                  style={[styles.dot, i === page ? styles.dotActive : null]}
                />
              ))}
            </View>
          </View>
        )}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.heartBurst,
            {
              opacity: heartOpacity,
              transform: [{ scale: heartScale }],
            },
          ]}
        >
          <IconHeart size={92} color="#ff2d55" filled />
        </Animated.View>
      </View>

      <View style={styles.actions}>
        <View style={styles.actionGroup}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={post.liked_by_me ? "Unlike" : "Like"}
            onPress={() => onLike(post)}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            hitSlop={8}
          >
            <IconHeart
              size={24}
              color={post.liked_by_me ? colors.error : colors.onSurface}
              filled={post.liked_by_me}
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${post.like_count} likes`}
            onPress={() => {
              if (post.like_count > 0) onOpenLikes(post);
            }}
            disabled={post.like_count <= 0}
            style={({ pressed }) => [
              styles.countBtn,
              pressed && post.like_count > 0 && styles.pressed,
            ]}
            hitSlop={8}
          >
            <Text style={styles.actionCount}>{post.like_count}</Text>
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Comments"
          onPress={() => onOpenComments(post)}
          style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
          hitSlop={8}
        >
          <IconComment size={24} color={colors.onSurface} />
          <Text style={styles.actionCount}>{post.comment_count}</Text>
        </Pressable>
      </View>

      {post.caption ? (
        <Text style={styles.caption}>
          <Text style={styles.captionName}>{post.author_name} </Text>
          {post.caption}
        </Text>
      ) : null}

      <FeedPostMenu
        post={post}
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        onAuthorBlocked={onAuthorBlocked}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceLowest,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.outlineVariant,
    paddingBottom: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 6,
  },
  authorHit: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 8,
    ...Platform.select({ web: { cursor: "pointer" } as object, default: {} }),
  },
  headerText: { flex: 1, minWidth: 0 },
  name: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.onSurface,
  },
  meta: {
    fontSize: 11,
    color: colors.onSurfaceVariant,
    marginTop: 1,
  },
  moreBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 20,
    marginRight: 6,
  },
  mediaWrap: {
    position: "relative",
    overflow: "hidden",
  },
  heartBurst: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 4,
  },
  dots: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 5,
    paddingTop: 8,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.outlineVariant,
  },
  dotActive: { backgroundColor: colors.primary },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  actionGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 4,
    borderRadius: radii.sm,
  },
  countBtn: {
    paddingVertical: 4,
    paddingHorizontal: 4,
    borderRadius: radii.sm,
  },
  pressed: { opacity: 0.7 },
  actionCount: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.onSurface,
    minWidth: 12,
  },
  caption: {
    paddingHorizontal: 14,
    paddingTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: colors.onSurface,
  },
  captionName: { fontWeight: "700" },
});
