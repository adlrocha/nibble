// What an agent says of a pull request, through vert: asked for with a button, since it takes minutes and tokens. Each
// point leads to the code it is about.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Text } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useState } from "react";
import styles from "./app.module.css";
import type { CodeRef, Explanation, ExplanationNow, PullKey } from "./contract.ts";
import { messages } from "./messages.ts";
import type { PullsHeld } from "./parts.tsx";

const ASK_EVERY = 3_000;

type ExplainProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly headSha: string;
	readonly onRef: (ref: CodeRef) => void;
};

export function Explain({ held, pullKey, headSha, onRef }: ExplainProps) {
	const { t } = useMessages(messages);
	const { plain } = held;
	const reading = useAction(held);
	const starting = useAction(held);
	const { overlap } = reading;
	const [now, setNow] = useState<ExplanationNow>();
	const { repository, number } = pullKey;
	const isRunning = now?.running === true;
	useEffect(() => {
		let isCurrent = true;
		const read = () =>
			void overlap((ctx) => plain.explanation({ repository, number }, ctx)).then((answer) => {
				if (isCurrent && answer.kind === "done") setNow(answer.value);
			});
		read();
		// While one is made, here or from another page, its end is asked for.
		const timer = isRunning ? setInterval(read, ASK_EVERY) : undefined;
		return () => {
			isCurrent = false;
			clearInterval(timer);
		};
	}, [isRunning, number, overlap, plain, repository]);
	const explanation = now?.explanation ?? undefined;
	const start = async () => {
		// The same commit asked again is asked anew; a later one has no answer yet.
		const fresh = explanation?.headSha === headSha;
		const answer = await starting.run((ctx) => plain.explain({ repository, number, fresh }, ctx));
		if (answer.kind === "done") setNow(answer.value);
	};
	return (
		<section aria-label={t("explain")} className={styles.explain}>
			<div className={styles.bar}>
				<Button
					disabled={now === undefined}
					hierarchy="secondary"
					iconStart={<AutoAwesomeIcon />}
					onClick={() => void start()}
					pending={isRunning || starting.pending}
				>
					{t(explanation === undefined ? "explain" : "explainAgain")}
				</Button>
				<Text className={styles.meta}>
					{isRunning
						? t("explaining")
						: explanation === undefined
							? t("explainNote")
							: explanation.headSha === headSha
								? (explanation.agent ?? "")
								: t("explainedEarlier")}
				</Text>
			</div>
			<ErrorLine text={starting.error ?? reading.error ?? now?.error ?? undefined} />
			{explanation !== undefined && <Explained explanation={explanation} onRef={onRef} />}
		</section>
	);
}

type ExplainedProps = { readonly explanation: Explanation; readonly onRef: (ref: CodeRef) => void };

function Explained({ explanation, onRef }: ExplainedProps) {
	const { t } = useMessages(messages);
	const { intent, steps, behaviors, concerns, rules, impact, unexplained } = explanation;
	const refs = (of: readonly CodeRef[]) => <Refs onRef={onRef} refs={of} />;
	return (
		<div className={styles.explained}>
			<Markdown text={intent} />
			<Points items={concerns} title={t("concerns")}>
				{(concern) => (
					<>
						<Markdown text={concern.text} />
						{refs(concern.refs)}
					</>
				)}
			</Points>
			<Points items={rules} title={t("rules")}>
				{(rule) => (
					<>
						<Text>{rule.rule}</Text>
						<Markdown text={rule.detail} />
						{refs(rule.refs)}
					</>
				)}
			</Points>
			<Points items={behaviors} title={t("behavior")}>
				{(behavior) => (
					<>
						<Text>{behavior.title}</Text>
						{behavior.before !== "" && <Markdown text={`**${t("before")}** ${behavior.before}`} />}
						{behavior.after !== "" && <Markdown text={`**${t("after")}** ${behavior.after}`} />}
						<Text className={styles.meta}>
							{behavior.tests.length === 0 ? t("untested") : behavior.tests.join(", ")}
						</Text>
						{refs(behavior.refs)}
					</>
				)}
			</Points>
			<Points items={steps} title={t("readingOrder")}>
				{(step) => (
					<>
						<Text>{step.title}</Text>
						<Markdown text={step.detail} />
						{refs(step.refs)}
					</>
				)}
			</Points>
			{impact !== null && (
				<Points items={[impact]} title={t("impact")}>
					{(text) => <Markdown text={text} />}
				</Points>
			)}
			{unexplained.length > 0 && (
				<Points items={[unexplained]} title={t("unexplained")}>
					{refs}
				</Points>
			)}
		</div>
	);
}

type PointsProps<T> = {
	readonly title: string;
	readonly items: readonly T[];
	readonly children: (item: T) => ReactNode;
};

/** A titled list; nothing without items. */
function Points<T>({ title, items, children }: PointsProps<T>) {
	if (items.length === 0) return null;
	return (
		<section className={styles.points}>
			<Heading level={3}>{title}</Heading>
			<ol>
				{items.map((item, at) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: an explanation's points never move.
					<li key={at}>{children(item)}</li>
				))}
			</ol>
		</section>
	);
}

/** The code a point is about, as buttons that go there. */
function Refs({ refs, onRef }: { readonly refs: readonly CodeRef[]; readonly onRef: (ref: CodeRef) => void }) {
	if (refs.length === 0) return null;
	return (
		<div className={styles.refs}>
			{refs.map((ref) => (
				<button
					className={styles.ref}
					key={`${ref.path}:${ref.hunk}:${ref.label}`}
					onClick={() => onRef(ref)}
					type="button"
				>
					{ref.label === "" ? ref.path : ref.label}
				</button>
			))}
		</div>
	);
}
