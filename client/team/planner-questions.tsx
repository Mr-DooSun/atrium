import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { MAX_ANSWER_TEXT, isAnswered, openRound, undeliveredRound, type TeamAnswer, type TeamPlanning, type TeamQuestionRound } from "../../shared/team/planning";
import type { PlannerReply } from "../../shared/team/planning-rpc";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { Action, Field, Note, TeamCard } from "./controls";
import type { PlanningStatus } from "./planning-feed";
import { teamText } from "./strings";

/** The round the question card shows: one waiting for the user, or a reply not known to have arrived. */
export function shownRound(planning: TeamPlanning | undefined): TeamQuestionRound | undefined {
  return undeliveredRound(planning) ?? openRound(planning);
}

export const blankAnswers = (round: Pick<TeamQuestionRound, "questions">): TeamAnswer[] => round.questions.map(() => ({ choices: [], text: "" }));

/** One option by default; pressing the chosen one again clears it. */
export function toggleChoice(answer: TeamAnswer, choice: number, multiple = false): TeamAnswer {
  const chosen = answer.choices.includes(choice);
  const choices = chosen ? answer.choices.filter(value => value !== choice) : multiple ? [...answer.choices, choice].sort((a, b) => a - b) : [choice];
  return { ...answer, choices };
}

// Answers typed but not sent yet, by round: closing the screen must not lose them while the app runs.
const typed = new Map<string, TeamAnswer[]>();

export function usePlannerAnswers(round: TeamQuestionRound | undefined) {
  const [, redraw] = useState(0);
  const answers = !round ? [] : round.resolution ? round.resolution.answers : typed.get(round.id) ?? blankAnswers(round);
  return {
    answers,
    change(index: number, answer: TeamAnswer) {
      if (!round || round.resolution) return;
      typed.set(round.id, answers.map((entry, at) => at === index ? answer : entry));
      redraw(value => value + 1);
    },
    forget() { if (round) typed.delete(round.id); },
  };
}

/** The choice under the goal: may the planner ask first. Locked with a reason when it cannot apply. */
export function PlannerQuestionsSwitch({ p, value, status, disabled, onChange }: {
  p: Palette; value: boolean; status: PlanningStatus; disabled: boolean; onChange(value: boolean): void;
}) {
  const { t } = useTranslation(teamText);
  const unsupported = status === "unsupported";
  return <View testID="team-planner-questions" style={{ minWidth: 0 }}>
    <TeamCard p={p} compact>
      <SettingsSwitch label={t("askFirst")} value={value && !unsupported} disabled={disabled || unsupported} onValueChange={onChange} />
      {/* In line with the switch's own label. */}
      <View style={{ paddingHorizontal: SPACE.lg, paddingBottom: SPACE.sm }}>
        <Note p={p}>{t(unsupported ? "askFirstUnsupported" : value ? "askFirstHint" : "askFirstOffHint")}</Note>
      </View>
    </TeamCard>
  </View>;
}

/** aria-checked as well as accessibilityState: react-native-web passes only the former to the page. */
function OptionRow({ p, label, description, selected, multiple, disabled, onPress }: {
  p: Palette; label: string; description?: string; selected: boolean; multiple: boolean; disabled: boolean; onPress(): void;
}) {
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole={multiple ? "checkbox" : "radio"} accessibilityLabel={[label, description].filter(Boolean).join(". ")}
    accessibilityState={{ checked: selected, disabled }} aria-checked={selected} disabled={disabled} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md, minHeight: TOUCH_TARGET, paddingHorizontal: SPACE.md, paddingVertical: SPACE.md,
      borderWidth: 1, borderColor: focused ? p.running : selected ? p.foreground : p.guide, borderRadius: RADIUS.md, backgroundColor: selected ? p.selected : pressed ? p.pressed : p.background, minWidth: 0 })}>
    <View style={{ height: TYPE.body.lineHeight, justifyContent: "center" }}>
      <Icon name={multiple ? selected ? "SquareCheck" : "Square" : selected ? "CircleDot" : "Circle"} size={16} color={selected ? p.foreground : p.muted} />
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
      <Text style={{ color: p.foreground, ...TYPE.body }}>{label}</Text>
      {description && <Text style={{ color: p.muted, ...TYPE.meta }}>{description}</Text>}
    </View>
  </Pressable>;
}

/** The planner's questions, in place of its status card. A stored reply is shown but not editable. */
export function PlannerQuestionCard({ p, round, answers, onChange, failed, disabled }: {
  p: Palette; round: TeamQuestionRound; answers: readonly TeamAnswer[]; onChange(index: number, answer: TeamAnswer): void; failed: boolean; disabled: boolean;
}) {
  const { t } = useTranslation(teamText);
  const undelivered = !!round.resolution;
  const locked = disabled || undelivered;
  return <View testID="team-planner-question-card" style={{ gap: SPACE.lg, minWidth: 0 }}>
    <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md, minWidth: 0 }}>
      <View style={{ height: TYPE.heading.lineHeight, justifyContent: "center" }}><Icon name="MessageCircleQuestion" size={20} color={p.warning} /></View>
      <View style={{ flex: 1, gap: SPACE.xs, minWidth: 0 }}>
        <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{t(undelivered ? "answersUndelivered" : "proposalQuestions")}</Text>
        <Note p={p}>{t(undelivered ? "answersUndeliveredHint" : "proposalQuestionsHint")}</Note>
        {failed && <Note p={p} error>{t("questionsTurnFailed")}</Note>}
      </View>
    </View>
    {round.resolution?.kind === "skipped" ? <Note p={p}>{t("questionsSkipped")}</Note> : round.questions.map((question, index) => {
      const answer = answers[index] ?? { choices: [], text: "" };
      return <View key={index} style={{ gap: SPACE.sm, minWidth: 0 }}>
        <Text style={{ color: p.foreground, ...TYPE.body, fontWeight: "600" }}>{`${index + 1}. ${question.question}`}</Text>
        {question.multiple && question.options && <Note p={p}>{t("questionMultiple")}</Note>}
        {question.options && <View accessibilityRole={question.multiple ? undefined : "radiogroup"} accessibilityLabel={question.question} style={{ gap: SPACE.sm }}>
          {question.options.map((option, choice) => <OptionRow key={choice} p={p} label={option.label} description={option.description} multiple={!!question.multiple}
            selected={answer.choices.includes(choice)} disabled={locked} onPress={() => onChange(index, toggleChoice(answer, choice, question.multiple))} />)}
        </View>}
        <Field label={t(question.options ? "questionOwnAnswer" : "questionAnswer")} p={p} value={answer.text} maxLength={MAX_ANSWER_TEXT} multiline={!question.options}
          onChange={text => onChange(index, { ...answer, text })} disabled={locked} />
      </View>;
    })}
  </View>;
}

/** The question stage's own footer buttons: one filled action, one alternative, the chat as a link. */
export function PlannerQuestionActions({ p, round, answers, disabled, onReply, onOpenConversation }: {
  p: Palette; round: TeamQuestionRound; answers: readonly TeamAnswer[]; disabled: boolean; onReply(reply: PlannerReply): void; onOpenConversation?: () => void;
}) {
  const { t } = useTranslation(teamText);
  return <>
    {round.resolution
      ? <Action label={t("answersResend")} p={p} primary disabled={disabled} onPress={() => onReply({ kind: "resend" })} />
      : <>
        <Action label={t("answersSend")} p={p} primary disabled={disabled || !answers.some(isAnswered)}
          onPress={() => onReply({ kind: "answer", answers: answers.map(({ choices, text }) => ({ choices: [...choices], text })) })} />
        <Action label={t("answersSkip")} p={p} disabled={disabled} onPress={() => onReply({ kind: "skip" })} />
      </>}
    {onOpenConversation && <Action label={t("refinementConversation")} p={p} link onPress={onOpenConversation} />}
  </>;
}
