// An agent's open permission request, answered right in its pane: a question form (pick options,
// or type an answer), a plan to approve, or a tool call to allow. Answers are the ones Paseo's own
// chat sends (permission-form.ts); a request that can't be answered here still links to Paseo.
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { respondToPermission, type PermissionRequest, type PermissionResponse } from "../pending-permissions";
import { useHoldScreen } from "../screen-stack";
import { readableOn } from "./layout";
import { MONO } from "./chat-rows";
import { demoteHeadings } from "./timeline";
import {
  allAnswered,
  buildAnswers,
  parseQuestions,
  planText,
  requestActions,
  requestSummary,
  showsTextInput,
  submitEmptyOnDismiss,
  togglePick,
  type FormQuestion,
  type Picks,
  type Typed,
} from "./permission-form";

export function PermissionCard({
  agent,
  requests,
  p,
  onOpen,
}: {
  agent: AgentRef;
  requests: readonly PermissionRequest[];
  p: Palette;
  onOpen(): void;
}) {
  const { t } = useTranslation(panesText);
  // Oldest first, like Paseo: answer one, the next comes up.
  const request = requests[0];
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  useHoldScreen(sending || failed);
  if (!request) return null;
  const send = (response: PermissionResponse) => {
    if (sending) return;
    setSending(true);
    setFailed(false);
    respondToPermission(agent.hostId, agent.id, request.id, response)
      .catch((error: unknown) => {
        console.warn(`[atrium] pane ${agent.id}: answering permission ${request.id} failed`, error);
        setFailed(true);
      })
      // On success the request leaves the agent's list and this card moves on (or goes).
      .finally(() => setSending(false));
  };
  const questions = request.kind === "question" ? parseQuestions(request.input) : null;
  const plan = request.kind === "plan" ? planText(request) : null;
  const icon = questions ? "MessageCircleQuestion" : plan ? "ListChecks" : "ShieldAlert";
  const heading = questions ? t("questionTitle") : plan ? t("planTitle") : t("permissionTitle");

  return (
    <View
      accessibilityRole="alert"
      style={{ margin: 8, marginTop: 4, borderRadius: 10, borderWidth: 1, borderColor: p.warning, backgroundColor: p.background, overflow: "hidden" }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 }}>
        <Icon name={icon} size={14} color={p.warning} />
        <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: 12.5, fontWeight: "700" }}>{heading}</Text>
        {requests.length > 1 ? <Text style={{ color: p.muted, fontSize: 11 }}>{t("moreRequests", { n: requests.length - 1 })}</Text> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={t("openInPaseo")} onPress={onOpen} hitSlop={6}>
          <Icon name="ExternalLink" size={13} color={p.muted} />
        </Pressable>
      </View>
      {/* Long forms and plans scroll inside the card; the chat above keeps its room. */}
      <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8, gap: 8 }}>
        {questions ? (
          <QuestionForm key={request.id} questions={questions} p={p} sending={sending} onSubmit={(answers) => send({ behavior: "allow", updatedInput: { ...(request.input ?? {}), answers } })} onDismiss={(answers) => send(answers ? { behavior: "allow", updatedInput: { ...(request.input ?? {}), answers } } : { behavior: "deny", message: "Dismissed by user" })} />
        ) : (
          <RequestBody request={request} plan={plan} p={p} sending={sending} onAnswer={send} />
        )}
        {failed ? <Text style={{ color: p.danger, fontSize: 11.5 }}>{t("respondFailed")}</Text> : null}
      </ScrollView>
    </View>
  );
}

/** A plan or tool request: what it wants, then its actions (or Allow / Deny). */
function RequestBody({
  request,
  plan,
  p,
  sending,
  onAnswer,
}: {
  request: PermissionRequest;
  plan: string | null;
  p: Palette;
  sending: boolean;
  onAnswer(response: PermissionResponse): void;
}) {
  const { t } = useTranslation(panesText);
  const summary = plan ? null : requestSummary(request);
  const actions = requestActions(request.actions, { allow: t("allow"), deny: t("deny") });
  return (
    <>
      {request.title || !plan ? (
        <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{request.title || request.name}</Text>
      ) : null}
      {summary ? (
        <View style={{ borderRadius: 6, backgroundColor: p.hover, paddingHorizontal: 8, paddingVertical: 8 }}>
          <Text selectable numberOfLines={6} style={{ color: p.foreground, fontSize: 12, fontFamily: MONO }}>{summary}</Text>
        </View>
      ) : null}
      {request.description && request.description.trim() !== summary ? (
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{request.description}</Text>
      ) : null}
      {plan ? <Markdown>{demoteHeadings(plan, 3)}</Markdown> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        {actions.map((a, i) => (
          <ActionButton
            key={`${a.id ?? a.behavior}:${i}`}
            label={a.label}
            variant={a.variant}
            disabled={sending}
            p={p}
            onPress={() =>
              onAnswer(
                a.behavior === "allow"
                  ? { behavior: "allow", ...(a.id ? { selectedActionId: a.id } : {}) }
                  : { behavior: "deny", ...(a.id ? { selectedActionId: a.id } : {}) },
              )
            }
          />
        ))}
      </View>
    </>
  );
}

/** One or more questions: options to pick (one or several), maybe a typed answer. */
function QuestionForm({
  questions,
  p,
  sending,
  onSubmit,
  onDismiss,
}: {
  questions: FormQuestion[];
  p: Palette;
  sending: boolean;
  onSubmit(answers: Record<string, string>): void;
  /** With answers when the form is submitted empty instead of refused. */
  onDismiss(answers: Record<string, string> | null): void;
}) {
  const { t } = useTranslation(panesText);
  const [picks, setPicks] = useState<Picks>([]);
  const [typed, setTyped] = useState<Typed>([]);
  const ready = allAnswered(questions, picks, typed);
  useHoldScreen(picks.length > 0 || typed.length > 0);
  const dismissLabel = useMemo(() => questions.find((q) => q.dismissLabel)?.dismissLabel ?? t("dismiss"), [questions, t]);
  return (
    <>
      {questions.map((q, qi) => (
        <View key={qi} style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1, backgroundColor: p.hover }}>
              <Text numberOfLines={1} style={{ color: p.muted, fontSize: 10.5, fontWeight: "700" }}>{q.header}</Text>
            </View>
          </View>
          <Text style={{ color: p.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{q.question}</Text>
          {q.options.map((o, oi) => {
            const on = picks[qi]?.has(oi) ?? false;
            return (
              <Pressable
                key={oi}
                accessibilityRole={q.multiSelect ? "checkbox" : "radio"}
                accessibilityState={{ checked: on, disabled: sending }}
                aria-checked={on}
                disabled={sending}
                onPress={() => setPicks((prev) => togglePick(prev, qi, oi, q.multiSelect))}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 8,
                  paddingHorizontal: 8,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: on ? p.running : p.guide,
                  backgroundColor: on ? p.selected : pressed ? p.pressed : "transparent",
                })}
              >
                <View style={{ paddingTop: 1 }}>
                  <Icon
                    name={q.multiSelect ? (on ? "SquareCheck" : "Square") : on ? "CircleDot" : "Circle"}
                    size={14}
                    color={on ? p.running : p.muted}
                  />
                </View>
                <View style={{ flex: 1, gap: 1 }}>
                  <Text style={{ color: p.foreground, fontSize: 12.5, fontWeight: on ? "600" : "400" }}>{o.label}</Text>
                  {/* Some agents repeat the label as its description: say it once. */}
                  {o.description && o.description.trim() !== o.label.trim() ? <Text style={{ color: p.muted, fontSize: 11.5, lineHeight: 16 }}>{o.description}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {showsTextInput(q) ? (
            <TextInput
              value={typed[qi] ?? ""}
              onChangeText={(value: string) =>
                setTyped((prev) => {
                  const next = [...prev];
                  next[qi] = value;
                  return next;
                })
              }
              editable={!sending}
              placeholder={q.placeholder ?? t("otherAnswer")}
              placeholderTextColor={p.muted}
              accessibilityLabel={q.placeholder ?? t("otherAnswer")}
              style={{
                minHeight: 32,
                paddingHorizontal: 8,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                color: p.foreground,
                fontSize: 12.5,
              }}
            />
          ) : null}
        </View>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <ActionButton
          label={dismissLabel}
          variant="secondary"
          disabled={sending}
          p={p}
          onPress={() => onDismiss(submitEmptyOnDismiss(questions) ? buildAnswers(questions, picks, typed) : null)}
        />
        <ActionButton label={t("submit")} variant="primary" disabled={sending || !ready} p={p} onPress={() => onSubmit(buildAnswers(questions, picks, typed))} />
      </View>
    </>
  );
}

function ActionButton({
  label,
  variant,
  disabled,
  p,
  onPress,
}: {
  label: string;
  variant: "primary" | "secondary" | "danger";
  disabled: boolean;
  p: Palette;
  onPress(): void;
}) {
  const fill = variant === "primary" ? p.running : variant === "danger" ? p.danger : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 7,
        borderWidth: fill ? 0 : 1,
        borderColor: p.guide,
        backgroundColor: fill ?? (pressed ? p.pressed : "transparent"),
        opacity: disabled ? 0.45 : pressed ? 0.85 : 1,
      })}
    >
      <Text style={{ color: fill ? readableOn(fill) : p.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
