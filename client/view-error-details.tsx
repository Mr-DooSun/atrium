// Development builds only: Paseo replaces a sidebar view that throws with "Sidebar view failed to
// load." and keeps the error to itself, which on a phone leaves nothing to go on. This boundary
// shows the error and where it was thrown instead, with a retry, so a screenshot is enough.
import { Component, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Pressable, ScrollView, Text } from "react-native";

type State = { error: Error | null; where: string };

class Details extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, where: "" };
  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[Atrium] Sidebar view failed", error, info.componentStack);
    this.setState({ where: (info.componentStack ?? "").trim().split("\n").slice(0, 8).join("\n") });
  }
  render() {
    const { error, where } = this.state;
    if (!error) return this.props.children;
    const stack = (error.stack ?? "").split("\n").slice(0, 8).join("\n");
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
        <Text style={{ color: "#f87171", fontWeight: "600" }}>Atrium Dev sidebar error</Text>
        <Text selectable style={{ color: "#e5e5e5" }}>{error.name}: {error.message}</Text>
        <Text selectable style={{ color: "#a3a3a3", fontSize: 11 }}>{stack}</Text>
        <Text selectable style={{ color: "#a3a3a3", fontSize: 11 }}>{where}</Text>
        <Pressable onPress={() => this.setState({ error: null, where: "" })} style={{ padding: 8, borderRadius: 6, backgroundColor: "#333", alignSelf: "flex-start" }}>
          <Text style={{ color: "#e5e5e5" }}>Retry</Text>
        </Pressable>
      </ScrollView>
    );
  }
}

export function withErrorDetails<P extends object>(View: ComponentType<P>): ComponentType<P> {
  const Wrapped = (props: P) => <Details><View {...props} /></Details>;
  Wrapped.displayName = `WithErrorDetails(${View.displayName ?? View.name ?? "View"})`;
  return Wrapped;
}
