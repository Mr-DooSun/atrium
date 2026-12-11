import { ActivityIndicator, View } from "react-native";

/** Native and web spinner, drawn in the small space of a status marker. */
export function TeamGeneratingIndicator({ color }: { color: string }) {
  return <View testID="team-generating-spinner" style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
    <ActivityIndicator accessible={false} size="small" color={color} style={{ transform: [{ scale: 0.65 }] }} />
  </View>;
}
