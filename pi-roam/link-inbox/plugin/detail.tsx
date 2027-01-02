// One saved link's detail: its fetch state and source, every summary (comparable, one preferred), and its Q&A thread.
// Used by the app (`link/<id>`) and by the kind's own view. Every call goes through `useAction`, as the person.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, Workspace } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	type Action,
	ErrorLine,
	type Held,
	RowNote,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, type SessionModelsHold, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import styles from "./app.module.css";
import { type LinkId, LinkKind, type LinkRow, type Summary, type Turn } from "./contract.ts";
import { messages } from "./messages.ts";

/** Archives the link, or takes it out of the archive. */
export function toggleArchived(action: Action, write: WriteOfLink, row: LinkRow): void {
	void action.run((ctx) => write.setArchived({ archived: row.archived === 1 ? 0 : 1 }, ctx));
}

/** Deletes the link for good once the person confirms `question`, then calls `onDeleted`. */
export function deleteLink(
	action: Action,
	move: MoveOfPlace,
	row: LinkRow,
	question: string,
	onDeleted?: () => void,
): void {
	if (!window.confirm(question)) return;
	void action.run(async (ctx) => {
		await move.removeThing({ thing: row.link as LinkId }, ctx);
		onDeleted?.();
	});
}

/** The detail in the app: holds the link thing at Pi. */
export function LinkDetail({ link, onBack }: { readonly link: LinkId; readonly onBack: () => void }) {
	const hold = useHeld(LinkKind.contract, { workspace: PI_WORKSPACE, thing: link }, ["link"]);
	if (hold.kind === "loading") return <Text>…</Text>;
	if (hold.kind !== "ready")
		return <ErrorLine text={hold.kind === "failed" ? hold.error : (hold.why ?? "Not available")} />;
	return <DetailBody held={hold.held} onBack={onBack} />;
}

/** The detail's body, over a ready hold of the link (its `link` member read). */
export function DetailBody({ held, onBack }: { readonly held: HeldOfLink; readonly onBack?: () => void }) {
	const { t } = useMessages(messages);
	const row = held.data.link;
	const action = useAction(held);
	const write = held.can.write;
	const [editingSource, setEditingSource] = useState(false);
	const [override, setOverride] = useState<ModelChoice | null>(null);
	const models = useSessionModels(PI_WORKSPACE, "new");
	const place = useHeld(Workspace, { workspace: PI_WORKSPACE }, []);
	const move = place.kind === "ready" ? place.held.can.move : undefined;
	return (
		<div className={styles.scroll}>
			<Stack gap="medium" className={styles.detail} data-link-inbox-detail={row.link}>
				<div className={styles.detailHead}>
					{onBack !== undefined && (
						<Button hierarchy="tertiary" onClick={onBack} data-link-inbox-back>
							← {t("inbox")}
						</Button>
					)}
					<a href={row.url} target="_blank" rel="noreferrer noopener" className={styles.original}>
						{t("openOriginal")} ↗
					</a>
					{write !== undefined && (
						<Button hierarchy="tertiary" onClick={() => toggleArchived(action, write, row)}>
							{row.archived === 1 ? t("unarchive") : t("archive")}
						</Button>
					)}
					{move !== undefined && (
						<Button
							hierarchy="tertiary"
							semantic="negative"
							onClick={() => deleteLink(action, move, row, t("deleteConfirm"), onBack)}
							data-link-inbox-delete
						>
							{t("delete")}
						</Button>
					)}
				</div>
				<Stack gap="small">
					<span className={styles.detailTitle}>{row.fetch.title ?? row.url}</span>
					<RowNote>{row.url}</RowNote>
					{row.note !== undefined && <RowNote>{row.note}</RowNote>}
					{row.fetch.author !== undefined && <RowNote>{row.fetch.author}</RowNote>}
				</Stack>
				<FetchPanel row={row} write={write} action={action} onEditSource={() => setEditingSource(true)} />
				<ErrorLine text={action.error} />
				<ModelOverride models={models} value={override} onChange={setOverride} onNone={() => setOverride(null)} />
				{editingSource ? (
					<SourceEditor row={row} write={write} action={action} onClose={() => setEditingSource(false)} />
				) : (
					<RowNote>{t("sourceHint")}</RowNote>
				)}
				<Summaries row={row} write={write} action={action} override={override} />
				<Thread row={row} write={write} action={action} override={override} />
			</Stack>
		</div>
	);
}

/** The optional model override, with a list failure shown instead of an indefinitely loading picker. */
export function ModelOverride({
	models,
	value,
	onChange,
	onNone,
}: {
	readonly models: SessionModelsHold;
	readonly value: ModelChoice | null;
	readonly onChange: (choice: ModelChoice) => void;
	readonly onNone: () => void;
}) {
	if (models.kind === "failed" || models.kind === "unavailable")
		return <ErrorLine text={models.kind === "failed" ? models.error : models.why} />;
	return (
		<div className={styles.modelRow}>
			<ModelPicker
				models={models.kind === "ready" ? models.rows : undefined}
				value={value}
				onChange={onChange}
				onNone={onNone}
				variant="field"
			/>
		</div>
	);
}

function FetchPanel({
	row,
	write,
	action,
	onEditSource,
}: {
	readonly row: LinkRow;
	readonly write: WriteOfLink | undefined;
	readonly action: Action;
	readonly onEditSource: () => void;
}) {
	const { t } = useMessages(messages);
	const busy = row.fetch.status === "fetching" || row.fetch.status === "pending";
	return (
		<div className={styles.fetch}>
			{busy && <Text>{t("fetching")}</Text>}
			{row.fetch.error !== undefined && <ErrorLine text={row.fetch.error} />}
			{row.source === undefined && !busy && <Text>{t("fetchFailed")}</Text>}
			{write !== undefined && (
				<div className={styles.fetchActions}>
					<Button
						hierarchy="secondary"
						pending={busy}
						onClick={() => void action.run((ctx) => write.fetch({}, ctx))}
						data-link-inbox-retry
					>
						{row.source === undefined ? t("retry") : t("refetch")}
					</Button>
					{row.fetch.threadAvailable !== undefined && (
						<Button
							hierarchy="tertiary"
							onClick={() => void action.run((ctx) => write.fetch({ fullThread: 1 }, ctx))}
							data-link-inbox-full-thread
						>
							{t("fetchFullThread")}
						</Button>
					)}
					<Button hierarchy="tertiary" onClick={onEditSource}>
						{t("editSource")}
					</Button>
				</div>
			)}
		</div>
	);
}

function SourceEditor({
	row,
	write,
	action,
	onClose,
}: {
	readonly row: LinkRow;
	readonly write: WriteOfLink | undefined;
	readonly action: Action;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const [text, setText] = useState(row.source ?? "");
	return (
		<Stack gap="small">
			<Text>{t("source")}</Text>
			<TextArea value={text} onValueChange={(next: string) => setText(next)} rows={10} data-link-inbox-source />
			<div>
				<Button
					hierarchy="primary"
					disabled={write === undefined}
					onClick={() =>
						void action.run(async (ctx) => {
							if (write !== undefined) await write.setSource({ source: text }, ctx);
							onClose();
						})
					}
				>
					{t("saveSource")}
				</Button>
				<Button hierarchy="tertiary" onClick={onClose}>
					{t("cancel")}
				</Button>
			</div>
		</Stack>
	);
}

/** Every summary, newest first; the preferred one first and marked. Each shows its model and prompt version. */
function Summaries({
	row,
	write,
	action,
	override,
}: {
	readonly row: LinkRow;
	readonly write: WriteOfLink | undefined;
	readonly action: Action;
	readonly override: ModelChoice | null;
}) {
	const { t } = useMessages(messages);
	const ordered = [...row.summaries].sort((a, b) => (b.preferred ?? 0) - (a.preferred ?? 0));
	return (
		<section className={styles.summaries}>
			<div className={styles.sectionHead}>
				<span className={styles.sectionTitle}>{t("summaries")}</span>
				{write !== undefined && (
					<Button
						hierarchy="secondary"
						disabled={row.source === undefined}
						onClick={() => void action.run((ctx) => write.summarize({ model: override }, ctx))}
						data-link-inbox-summarize
					>
						{row.summaries.length === 0 ? t("summarize") : t("reSummarize")}
					</Button>
				)}
			</div>
			{ordered.length === 0 ? (
				<RowNote>{row.source === undefined ? t("missingContent") : t("noSummary")}</RowNote>
			) : (
				ordered.map((summary) => <SummaryCard key={summary.id} summary={summary} write={write} action={action} />)
			)}
		</section>
	);
}

function SummaryCard({
	summary,
	write,
	action,
}: {
	readonly summary: Summary;
	readonly write: WriteOfLink | undefined;
	readonly action: Action;
}) {
	const { t } = useMessages(messages);
	return (
		<article className={styles.summary} data-link-inbox-summary={summary.id}>
			<Markdown text={summary.markdown} />
			<footer className={styles.summaryMeta}>
				<RowNote>
					{summary.model ?? ""} · prompt v{summary.promptVersion}
					{summary.preferred === 1 ? ` · ${t("defaultSummary")}` : ""}
				</RowNote>
				{write !== undefined && summary.preferred !== 1 && (
					<Button
						hierarchy="tertiary"
						onClick={() => void action.run((ctx) => write.preferSummary({ summary: summary.id }, ctx))}
					>
						{t("setDefault")}
					</Button>
				)}
			</footer>
		</article>
	);
}

/** The link's Q&A thread: every earlier turn, then the ask box. */
function Thread({
	row,
	write,
	action,
	override,
}: {
	readonly row: LinkRow;
	readonly write: WriteOfLink | undefined;
	readonly action: Action;
	readonly override: ModelChoice | null;
}) {
	const { t } = useMessages(messages);
	const [question, setQuestion] = useState("");
	return (
		<section className={styles.thread}>
			<span className={styles.sectionTitle}>{t("thread")}</span>
			<RowNote>{t("threadHint")}</RowNote>
			{row.thread.map((turn) => (
				<TurnView key={turn.id} turn={turn} />
			))}
			{write !== undefined && (
				<form
					className={styles.askBox}
					onSubmit={(event) => {
						event.preventDefault();
						if (question.trim().length === 0) return;
						void action.run(async (ctx) => {
							await write.ask({ question: question.trim(), model: override }, ctx);
							setQuestion("");
						});
					}}
				>
					<Stack gap="small">
						<TextArea
							value={question}
							onValueChange={(next: string) => setQuestion(next)}
							placeholder={t("askPlaceholder")}
							aria-label={t("askPlaceholder")}
							rows={2}
							data-link-inbox-ask
						/>
						<Button
							type="submit"
							hierarchy="primary"
							disabled={question.trim().length === 0 || row.source === undefined}
							pending={action.pending}
							data-link-inbox-ask-send
						>
							{t("ask")}
						</Button>
					</Stack>
				</form>
			)}
		</section>
	);
}

function TurnView({ turn }: { readonly turn: Turn }) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.turn} data-link-inbox-turn={turn.id}>
			<div className={styles.question}>{turn.question}</div>
			{turn.status === "answering" && <RowNote>{t("thinking")}</RowNote>}
			{turn.status === "failed" && <ErrorLine text={turn.error ?? t("askFailed")} />}
			{turn.answer !== undefined && <Markdown text={turn.answer} />}
			{turn.model !== undefined && <RowNote>{turn.model}</RowNote>}
		</div>
	);
}

/** The link's hold as this file uses it (the `link` member read). */
type HeldOfLink = Held<typeof LinkKind.contract, readonly ["link"]>;
/** The link's Write access (its methods), when the reader has it. */
type WriteOfLink = NonNullable<HeldOfLink["can"]["write"]>;
/** Global's Move access, which deletes what is in it. */
type MoveOfPlace = NonNullable<Held<typeof Workspace, readonly []>["can"]["move"]>;
