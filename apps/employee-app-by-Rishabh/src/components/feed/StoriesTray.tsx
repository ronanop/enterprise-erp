import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Avatar } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { useEmployeeProfilePhotoUri } from "@/hooks/use-employee-profile-photo";
import { useMyProfilePhotoUri } from "@/hooks/use-my-profile-photo";
import { colors } from "@/theme/colors";
import type { EssStoryTrayAuthor } from "@/types/api";

type Props = {
  authors: EssStoryTrayAuthor[];
  onOpenAuthor: (author: EssStoryTrayAuthor) => void;
  onAddStory: () => void;
};

/** Instagram-style horizontal story rings above the feed. */
export function StoriesTray({ authors, onOpenAuthor, onAddStory }: Props) {
  const mine = authors.find((a) => a.is_me);
  const others = authors.filter((a) => !a.is_me);
  const myPhotoUri = useMyProfilePhotoUri();

  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        <StoryRing
          name={mine ? "Your story" : "Your story"}
          authorName={mine?.author_name ?? "You"}
          hasStory={Boolean(mine && mine.story_count > 0)}
          hasUnseen={Boolean(mine?.has_unseen)}
          photoUri={myPhotoUri}
          isMe
          onPress={() => {
            if (mine && mine.story_count > 0) onOpenAuthor(mine);
            else onAddStory();
          }}
          onAdd={onAddStory}
        />
        {others.map((a) => (
          <OtherStoryRing
            key={a.author_employee_id}
            author={a}
            onPress={() => onOpenAuthor(a)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function OtherStoryRing({
  author,
  onPress,
}: {
  author: EssStoryTrayAuthor;
  onPress: () => void;
}) {
  const photoUri = useEmployeeProfilePhotoUri({
    employeeId: author.author_employee_id,
    hasPhoto: author.has_profile_photo,
    photoUrl: author.profile_photo_url,
    updatedAt: author.profile_photo_updated_at,
  });
  return (
    <StoryRing
      name={author.author_name.split(" ")[0] || author.author_name}
      authorName={author.author_name}
      hasStory
      hasUnseen={author.has_unseen}
      photoUri={photoUri}
      onPress={onPress}
    />
  );
}

function StoryRing({
  name,
  authorName,
  hasStory,
  hasUnseen,
  photoUri,
  isMe,
  onPress,
  onAdd,
}: {
  name: string;
  authorName: string;
  hasStory: boolean;
  hasUnseen: boolean;
  photoUri?: string | null;
  isMe?: boolean;
  onPress: () => void;
  onAdd?: () => void;
}) {
  // Keep ring + add-badge as siblings (not nested Pressables) so RN-web
  // does not emit <button> inside <button>.
  const ringFace = (
    <View style={styles.avatarWrap}>
      <Avatar
        name={authorName}
        size="md"
        uri={photoUri}
        mirrorSelfie={false}
      />
    </View>
  );

  return (
    <View style={styles.item}>
      <View style={styles.ringHit}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name} story`}
          onPress={onPress}
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          {hasStory ? (
            <LinearGradient
              colors={
                hasUnseen
                  ? ["#f09433", "#e6683c", "#dc2743", "#cc2366", "#bc1888"]
                  : ["#c3c6d7", "#c3c6d7"]
              }
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.ring}
            >
              <View style={styles.ringInner}>{ringFace}</View>
            </LinearGradient>
          ) : (
            <View style={[styles.ring, styles.ringEmpty]}>
              <View style={styles.ringInner}>{ringFace}</View>
            </View>
          )}
        </Pressable>
        {isMe ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add story"
            onPress={onAdd ?? onPress}
            style={styles.addBadge}
            hitSlop={6}
          >
            <IconPlus size={12} color="#fff" />
          </Pressable>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name} story`}
        onPress={onPress}
      >
        <Text style={styles.label} numberOfLines={1}>
          {name}
        </Text>
      </Pressable>
    </View>
  );
}

const RING = 68;
const INNER = 62;

const styles = StyleSheet.create({
  wrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(200,206,220,0.45)",
    backgroundColor: colors.surfaceLowest,
    paddingTop: 10,
    paddingBottom: 12,
  },
  row: {
    paddingHorizontal: 14,
    gap: 12,
    alignItems: "flex-start",
  },
  item: {
    width: 76,
    alignItems: "center",
    gap: 6,
  },
  ringHit: {
    width: RING,
    height: RING,
    position: "relative",
  },
  pressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  ring: {
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    alignItems: "center",
    justifyContent: "center",
    padding: 2.5,
  },
  ringEmpty: {
    backgroundColor: colors.outlineVariant,
  },
  ringInner: {
    width: INNER,
    height: INNER,
    borderRadius: INNER / 2,
    backgroundColor: colors.surfaceLowest,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarWrap: {
    position: "relative",
  },
  addBadge: {
    position: "absolute",
    right: -1,
    bottom: -1,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primaryContainer,
    borderWidth: 2.5,
    borderColor: colors.surfaceLowest,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: -0.1,
    color: colors.onSurfaceVariant,
    textAlign: "center",
    width: "100%",
  },
});
