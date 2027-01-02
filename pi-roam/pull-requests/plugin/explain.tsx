// What an agent says of a pull request, through vert: asked for with a button, since it takes minutes and tokens. This
// shows what changed; what it leaves to check is in needs.tsx.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Heading, Text } from "@earendil-works/elanor-react";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useState } from "react";
import styles from "./app.module.css";
import type { CodeRef, Diagram, Explanation, ExplanationNow, PullKey } from "./contract.ts";
import { messages } from "./messages.ts";
import type { PullsHeld } from "./parts.tsx";
import { placeWords } from "./places.ts";

const ASK_EVERY = 3_000;

/** The explanation of a pull request as it stands, and asking for one. */
export type Explaining = {
	readonly explanation: Explanation | undefined;
	/** Whether the last state is known yet. */
	readonly isKnown: boolean;
	readonly isRunning: boolean;
	readonly error: string | undefined;
	readonly start: () => Promise<void>;
};

export function useExplanation(held: PullsHeld, pullKey: PullKey, headSha: string | undefined): Explaining {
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
	return {
		explanation,
		isKnown: now !== undefined,
		isRunning: isRunning || starting.pending,
		error: starting.error ?? reading.error ?? now?.error ?? undefined,
		start: async () => {
			// The same commit asked again is asked anew; a later one has no answer yet.
			const fresh = explanation?.headSha === headSha;
			const answer = await starting.run((ctx) => plain.explain({ repository, number, fresh }, ctx));
			if (answer.kind === "done") setNow(answer.value);
		},
	};
}

type ChangedProps = { readonly explanation: Explanation; readonly onRef: (ref: CodeRef) => void };

/** What the pull request does, in the agent's words. */
export function Changed({ explanation, onRef }: ChangedProps) {
	const { t } = useMessages(messages);
	const { intent, diagram, steps, behaviors, impact } = explanation;
	return (
		<section aria-label={t("changed")} className={styles.explained}>
			<Heading level={2}>{t("changed")}</Heading>
			<Markdown text={intent} />
			{diagram !== undefined && <Picture diagram={diagram} onRef={onRef} />}
			<Points items={behaviors} title={t("behavior")}>
				{(behavior) => (
					<>
						<Text>{behavior.title}</Text>
						{behavior.before !== "" && <Markdown text={`**${t("before")}** ${behavior.before}`} />}
						{behavior.after !== "" && <Markdown text={`**${t("after")}** ${behavior.after}`} />}
						<Text className={styles.meta}>
							{behavior.tests.length === 0 ? t("untested") : t("testedBy", behavior.tests.join(", "))}
						</Text>
						<Refs onRef={onRef} refs={behavior.refs} />
					</>
				)}
			</Points>
			{impact !== null && (
				<Points items={[impact]} title={t("impact")}>
					{(text) => <Markdown text={text} />}
				</Points>
			)}
			{steps.length > 0 && (
				<details className={styles.body}>
					<summary>{t("readingOrder")}</summary>
					<Points items={steps}>
						{(step) => (
							<>
								<Text>{step.title}</Text>
								<Markdown text={step.detail} />
								<Refs onRef={onRef} refs={step.refs} />
							</>
						)}
					</Points>
				</details>
			)}
		</section>
	);
}

const SIGNS = { added: "+", changed: "~", removed: "−", same: "" } as const;

/** The diagram, an arrow a line: it reads the same on a phone. */
function Picture({
	diagram: { title, nodes, edges },
	onRef,
}: { readonly diagram: Diagram } & Pick<ChangedProps, "onRef">) {
	const { t } = useMessages(messages);
	const linked = new Set(edges.flatMap(({ from, to }) => [from, to]));
	const box = (at: number) => {
		const node = nodes[at]!;
		const [ref] = node.refs;
		const words = `${SIGNS[node.change]} ${node.label}`.trim();
		const label = node.change === "same" ? node.label : t("changedBox", node.label, node.change);
		return ref === undefined ? (
			<span className={styles.box} data-change={node.change} title={label}>
				{words}
			</span>
		) : (
			<button
				aria-label={label}
				className={styles.box}
				data-change={node.change}
				onClick={() => onRef(ref)}
				title={label}
				type="button"
			>
				{words}
			</button>
		);
	};
	return (
		<figure className={styles.picture}>
			<figcaption className={styles.meta}>{title}</figcaption>
			<ul>
				{edges.map((edge, at) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a diagram's arrows never move.
					<li key={at}>
						{box(edge.from)}
						<span className={styles.meta}>{[SIGNS[edge.change], edge.label, "→"].filter(Boolean).join(" ")}</span>
						{box(edge.to)}
					</li>
				))}
				{nodes.map(
					(_node, at) =>
						// biome-ignore lint/suspicious/noArrayIndexKey: nor do its boxes.
						linked.has(at) || <li key={at}>{box(at)}</li>,
				)}
			</ul>
		</figure>
	);
}

type PointsProps<T> = {
	readonly title?: string;
	readonly items: readonly T[];
	readonly children: (item: T) => ReactNode;
};

/** A titled list; nothing without items. */
function Points<T>({ title, items, children }: PointsProps<T>) {
	if (items.length === 0) return null;
	return (
		<section className={styles.points}>
			{title !== undefined && <Heading level={3}>{title}</Heading>}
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
export function Refs({ refs, onRef }: { readonly refs: readonly CodeRef[]; readonly onRef: (ref: CodeRef) => void }) {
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
					{placeWords(ref)}
				</button>
			))}
		</div>
	);
}
