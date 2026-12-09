import { Stack } from "@/components/nav/Stack";
import { stackScreenOptions } from "@/navigation/screenOptions";

export default function ProfileLayout() {
  return (
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Screen name="index" />
      <Stack.Screen name="personal" />
      <Stack.Screen name="change-password" />
      <Stack.Screen name="bank" />
      <Stack.Screen name="emergency" />
      <Stack.Screen name="education" />
      <Stack.Screen name="security" />
      <Stack.Screen name="digital-id" />
    </Stack>
  );
}
