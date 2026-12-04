import { useProject, type ProjectRef } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { projectColor, type Palette } from "./look";
import { readableOn } from "./panes/layout";

/** First letter or digit of a name, upper-cased; "#" when none. */
export function projectInitial(displayName: string): string {
  return displayName.match(/[\p{L}\p{N}]/u)?.[0].toLocaleUpperCase() ?? "#";
}

/** The name beside the tile is its label, so the tile is decorative. */
export function ProjectTile({ project, p, size, faded }: {
  project: ProjectRef;
  p: Palette;
  size: 14 | 16;
  faded?: boolean;
}) {
  const snapshot = useProject(project, (pr) => ({
    hostId: pr.hostId,
    rootPath: pr.rootPath,
    name: pr.displayName,
  }), (a, b) => a?.hostId === b?.hostId && a?.rootPath === b?.rootPath && a?.name === b?.name);
  if (!snapshot) return null;
  const fill = projectColor(p, snapshot.hostId, snapshot.rootPath);
  // Match the hidden sidebar row and the more strongly muted gone pane.
  const opacity = faded ? (size === 16 ? 0.5 : 0.4) : 1;
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size, height: size, borderRadius: 4, flexShrink: 0,
        backgroundColor: fill, alignItems: "center", justifyContent: "center", opacity,
      }}
    >
      <Text selectable={false} style={{
        color: readableOn(fill), fontSize: size === 16 ? 10 : 9,
        lineHeight: size, fontWeight: "700", textAlign: "center",
      }}>
        {projectInitial(snapshot.name)}
      </Text>
    </View>
  );
}
