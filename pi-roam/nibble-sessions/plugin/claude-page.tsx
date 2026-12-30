// Claude Code on the page: its settings among Pi's model providers, a step's line in the chat, and the form of what
// Claude asks, in the chat and in the Inbox. The list of sessions, their archive and their marks are Pi's own.
import { Button, Input, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	PickRow,
	type RequestFormProps,
	RowList,
	requestForm,
	SmartToyIcon,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type CardArgs, type Label, type ToolCard, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useState } from "react";
import {
	type AskedQuestion,
	type ClaudeAnswered,
	type ClaudeAsked,
	ClaudeAsks,
	ClaudeProvider,
	type ClaudeSettings,
	PERMISSION_MODES,
	type PermissionMode,
	STEP_TOOL,
} from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";
import styles from "./claude-page.module.css";

export function claudePage(self: FacetSelf): void {
	thingPage(self, ClaudeProvider, {
		title: messages.message("providerTitle"),
		icon: SmartToyIcon,
		views: [],
		configuration: true,
		settings: { component: ProviderSettings, read: SETTINGS_READ },
	});
	toolCard(self, STEP_TOOL, STEP_CARD);
	requestForm(self, ClaudeAsks, AskForm);
}

const SETTINGS_READ = ["settings"] as const;

function ProviderSettings({ held, readOnly }: ThingSettingsProps<typeof ClaudeProvider, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { settings } = held.data;
	const change = readOnly ? undefined : held.can.change;
	const set =
		change &&
		((to: Partial<ClaudeSettings>) => void action.run((ctx) => change.setSettings({ ...settings, ...to }, ctx)));
	return (
		<Stack gap="small">
			<Text className={styles.note}>{t("settingsNote")}</Text>
			<RowList>
				<PickRow
					data={{ "data-claude-permissions": "" }}
					description={t("permissionsNote")}
					label={t("permissions")}
					options={PERMISSION_MODES.map((value) => ({ value, label: t("permissionName", value) }))}
					pending={action.pending}
					presentation="dropdown"
					value={settings.permissions}
					// Cast: one of the options above.
					{...(set && { onPick: (to: string) => set({ permissions: to as PermissionMode }) })}
				/>
				<SwitchRow
					checked={settings.mirrors}
					data={{ "data-claude-mirrors": "" }}
					description={t("mirrorsNote")}
					disabled={action.pending}
					label={t("mirrors")}
					onChange={set && ((mirrors: boolean) => set({ mirrors }))}
				/>
				<SwitchRow
					checked={settings.alone}
					data={{ "data-claude-alone": "" }}
					description={t("aloneNote")}
					disabled={action.pending}
					label={t("alone")}
					onChange={set && ((alone: boolean) => set({ alone }))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

function stepOf(args: CardArgs): { readonly title: string; readonly kind: string; readonly file: string } {
	const { title, kind, file } = (args.kind === "object" ? args.value : {}) as Record<string, unknown>;
	const text = (value: unknown) => (typeof value === "string" ? value : "");
	return { title: text(title), kind: text(kind), file: text(file) };
}

const LOOKS: Readonly<Record<string, Pick<Label, "kind" | "verb">>> = {
	read: { kind: "read", verb: messages.message("stepRead") },
	edit: { kind: "edit", verb: messages.message("stepEdited") },
	search: { kind: "search", verb: messages.message("stepSearched") },
	agent: { kind: "agent", verb: messages.message("stepAgent") },
};

function label(args: CardArgs, isRunning: boolean): Label {
	const { title, kind } = stepOf(args);
	if (kind === "command")
		return { kind: "command", verb: messages.message(isRunning ? "stepRunning" : "stepRan"), object: title };
	return { ...(LOOKS[kind] ?? { kind: "tool", verb: messages.message("stepUsed") }), object: title };
}

/** A step of Claude's reads as one of Pi's own tools does. */
export const STEP_CARD: ToolCard = {
	describe: ({ args }) => label(args, false),
	running: ({ args }) => label(args, true),
	description: ({ args, output, status }) => {
		const lines = output.split("\n").filter((one) => one.trim() !== "");
		return stepOf(args).file || (status === "error" ? lines[0] : lines.at(-1)) || undefined;
	},
	summary: (count, place) => ({ message: messages.message("worked", place), count }),
	file: ({ args }) => {
		const { kind, file } = stepOf(args);
		return file !== "" && (kind === "read" || kind === "edit") ? file : undefined;
	},
	input: ({ details }) => {
		const { input, language } = (details ?? {}) as { readonly input?: string; readonly language?: string };
		return input === undefined || input === "" ? null : { code: input, ...(language && { language }) };
	},
};

export function AskForm({
	input,
	mine,
	status,
	compact,
	canAnswer,
	pending,
	answer,
}: RequestFormProps<ClaudeAsked, ClaudeAnswered>) {
	const { t } = useMessages(messages);
	const [note, setNote] = useState("");
	if (input.kind === "questions")
		return status === "open" ? (
			<Questions answer={answer} canAnswer={canAnswer} pending={pending} questions={input.questions} />
		) : (
			<Answered answers={mine?.answers ?? []} questions={input.questions} />
		);
	const isPlan = input.kind === "plan";
	const say = (allow: boolean) => void answer({ allow, note, answers: [] });
	return (
		<Stack data-claude-asks={input.kind} gap="small">
			<pre className={styles.detail} data-compact={compact ? "" : undefined} data-prose={isPlan ? "" : undefined}>
				{input.detail}
			</pre>
			{canAnswer && isPlan && (
				<Input
					aria-label={t("planNote")}
					onChange={(event) => setNote(event.currentTarget.value)}
					placeholder={t("planNote")}
					value={note}
				/>
			)}
			{canAnswer && (
				<Stack direction="row" gap="small" wrap="wrap">
					<Button
						data-claude-allow=""
						// What should change can't go along with a yes.
						disabled={isPlan && note.trim() !== ""}
						onClick={() => say(true)}
						pending={pending}
					>
						{t(isPlan ? "approvePlan" : "allow")}
					</Button>
					<Button data-claude-deny="" hierarchy="secondary" onClick={() => say(false)} pending={pending}>
						{t(isPlan ? "keepPlanning" : "deny")}
					</Button>
				</Stack>
			)}
		</Stack>
	);
}

/** What was chosen, once it is; one answered elsewhere shows its questions alone. */
function Answered({
	questions,
	answers,
}: {
	readonly questions: readonly AskedQuestion[];
	readonly answers: readonly string[];
}) {
	return (
		<Stack data-claude-asks="answered" gap="small">
			{questions.map(({ question }, at) => (
				<div className={styles.answered} key={question}>
					{questions.length > 1 && <span className={styles.note}>{question}</span>}
					<span>{answers[at]}</span>
				</div>
			))}
		</Stack>
	);
}

type Given = { readonly picked: readonly string[]; readonly own: string };
const NONE: Given = { picked: [], own: "" };
/** As Claude Code joins several answers itself. */
const answerOf = ({ picked, own }: Given): string => [...picked, own.trim()].filter((one) => one !== "").join(", ");

function Questions({
	questions,
	canAnswer,
	pending,
	answer,
}: Pick<RequestFormProps<ClaudeAsked, ClaudeAnswered>, "canAnswer" | "pending" | "answer"> & {
	readonly questions: readonly AskedQuestion[];
}) {
	const { t } = useMessages(messages);
	const [given, setGiven] = useState<readonly Given[]>(() => questions.map(() => NONE));
	const answers = given.map(answerOf);
	return (
		<Stack data-claude-asks="questions" gap="small">
			{questions.map((question, at) => (
				<Question
					given={given[at] ?? NONE}
					isAlone={questions.length === 1}
					isDisabled={!canAnswer}
					key={question.question}
					onChange={(next) => setGiven((now) => now.map((one, index) => (index === at ? next : one)))}
					question={question}
				/>
			))}
			{canAnswer && (
				<Stack direction="row" gap="small" wrap="wrap">
					<Button
						data-claude-allow=""
						disabled={answers.some((one) => one === "")}
						onClick={() => void answer({ allow: true, note: "", answers })}
						pending={pending}
					>
						{t("answer")}
					</Button>
					<Button
						data-claude-deny=""
						hierarchy="secondary"
						onClick={() => void answer({ allow: false, note: "", answers: [] })}
						pending={pending}
					>
						{t("skip")}
					</Button>
				</Stack>
			)}
		</Stack>
	);
}

function Question({
	question: { question, many, options },
	given,
	isAlone,
	isDisabled,
	onChange,
}: {
	readonly question: AskedQuestion;
	readonly given: Given;
	/** The card's title says the only question already. */
	readonly isAlone: boolean;
	readonly isDisabled: boolean;
	readonly onChange: (next: Given) => void;
}) {
	const { t } = useMessages(messages);
	const name = useId();
	const { picked, own } = given;
	return (
		<fieldset aria-label={question} className={styles.field} disabled={isDisabled}>
			{!isAlone && <legend>{question}</legend>}
			{options.map(({ label: option, about }) => (
				<label className={styles.option} key={option}>
					<input
						checked={picked.includes(option)}
						name={name}
						onChange={(event) => {
							const others = many ? picked.filter((one) => one !== option) : [];
							onChange({
								picked: event.currentTarget.checked ? [...others, option] : others,
								own: many ? own : "",
							});
						}}
						type={many ? "checkbox" : "radio"}
						value={option}
					/>
					<span>
						{option}
						{about !== "" && <span className={styles.note}> {about}</span>}
					</span>
				</label>
			))}
			<TextArea
				aria-label={t("otherAnswer")}
				disabled={isDisabled}
				onChange={(event) => onChange({ picked: many ? picked : [], own: event.currentTarget.value })}
				placeholder={t("otherAnswer")}
				rows={1}
				value={own}
			/>
		</fieldset>
	);
}
