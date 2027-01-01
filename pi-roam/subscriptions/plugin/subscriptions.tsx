// The Subscriptions button of the coding rail, and how much of each plan is used: a popover on a desktop, a sheet on a
// phone.
import { Button, Heading, IconButton, Meter } from "@earendil-works/elanor-react";
import {
	CloseIcon,
	ErrorLine,
	MonitoringIcon,
	Popover,
	SheetFrame,
	useAction,
	useHeld,
	useMe,
	useMessages,
	useNarrowViewport,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Limit, type Subscription, Subscriptions } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./subscriptions.module.css";

/** How often an open page reads the records again. Omarchy writes them every few minutes. */
const READ_EVERY = 60_000;
/** From here on a window counts as nearly used up. */
const HIGH = 0.9;

/** What a page knows: the records as last read, when that was, and why the last read failed. */
type Usage = {
	readonly all: readonly Subscription[];
	readonly now: number;
	readonly error: string | undefined;
	readonly reload: () => void;
};

/** The owner's subscriptions, read again while the page is looked at. Nobody else asks for them. */
function useUsage(): Usage {
	const me = useMe();
	const hold = useHeld(Subscriptions, me?.kind === "person" && me.owner ? {} : undefined, []);
	const source = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction();
	// Kept until a read succeeds: the action forgets its own error as soon as the next read starts.
	const [error, setError] = useState<string>();
	const [read, setRead] = useState<{ readonly all: readonly Subscription[]; readonly now: number }>({
		all: [],
		now: 0,
	});
	// Reads may overlap (the minute's, a press, a return to the tab), and only the one asked last counts.
	const latest = useRef(0);
	const reload = useCallback(() => {
		if (source === undefined || document.hidden) return;
		latest.current += 1;
		const turn = latest.current;
		void overlap((ctx) => source.read({}, ctx)).then((answer) => {
			if (turn !== latest.current) return;
			if (answer.kind === "done") setRead({ all: answer.value, now: Date.now() });
			setError(answer.kind === "done" ? undefined : answer.error);
		});
	}, [source, overlap]);
	useEffect(() => {
		reload();
		const timer = setInterval(reload, READ_EVERY);
		document.addEventListener("visibilitychange", reload);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", reload);
		};
	}, [reload]);
	return { ...read, error, reload };
}

const hasReset = ({ resetsAt }: Limit, now: number) => resetsAt !== null && resetsAt <= now;

/** The button, drawn once there is a subscription to show, or a reason why they can't be read. */
export function SubscriptionsButton() {
	const usage = useUsage();
	const phone = useNarrowViewport();
	if (usage.all.length === 0 && usage.error === undefined) return null;
	return phone ? <PhoneButton {...usage} /> : <DesktopButton {...usage} />;
}

function useTitle({ all, now }: Usage): string {
	const { t } = useMessages(messages);
	const usedUp = all.filter(({ limits }) => limits.some((one) => one.used >= 1 && !hasReset(one, now))).length;
	return usedUp === 0 ? t("title") : t("titleUsedUp", usedUp);
}

function PhoneButton(usage: Usage) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const title = useTitle(usage);
	const open = () => {
		usage.reload();
		sheet.open("subscriptions");
	};
	return (
		<>
			<Button data-subscriptions-button="" hierarchy="tertiary" iconStart={<MonitoringIcon />} onClick={open}>
				<span className={styles.name}>{title}</span>
			</Button>
			{sheet.isOpen("subscriptions") ? (
				<SheetFrame onClose={sheet.close} title={t("title")}>
					<List {...usage} />
				</SheetFrame>
			) : null}
		</>
	);
}

function DesktopButton(usage: Usage) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const title = useTitle(usage);
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				data-subscriptions-button=""
				onClick={usage.reload}
				render={<Button hierarchy="tertiary" iconStart={<MonitoringIcon />} />}
			>
				<span className={styles.name}>{title}</span>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" side="inline-end" sideOffset={4}>
					<Popover.Popup className={styles.popup}>
						<div className={styles.head}>
							<Popover.Title>{t("title")}</Popover.Title>
							<Popover.Close render={<IconButton aria-label={t("close")} hierarchy="tertiary" />}>
								<CloseIcon />
							</Popover.Close>
						</div>
						<List {...usage} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function List({ all, now, error }: Usage) {
	return (
		<>
			{error === undefined ? null : <ErrorLine text={error} />}
			<ul className={styles.list}>
				{all.map((one) => (
					<Row key={one.id} now={now} subscription={one} />
				))}
			</ul>
		</>
	);
}

function Row({ subscription, now }: { readonly subscription: Subscription; readonly now: number }) {
	const { t } = useMessages(messages);
	const { id, name, plan, limits, problem, checkedAt } = subscription;
	return (
		<li className={styles.row} data-subscription={id}>
			<div className={styles.head}>
				<Heading level={3} size={6}>
					{plan === "" ? name : `${name} ${plan}`}
				</Heading>
				{checkedAt === null ? null : (
					<span className={styles.quiet}>{t("checked", Math.max(0, now - checkedAt))}</span>
				)}
			</div>
			{problem === "" ? null : <p className={styles.problem}>{problem}</p>}
			{limits.map((limit) => (
				<Window key={limit.label} limit={limit} name={name} now={now} />
			))}
		</li>
	);
}

function Window({ limit, name, now }: { readonly limit: Limit; readonly name: string; readonly now: number }) {
	const { t } = useMessages(messages);
	const { label, used, resetsAt } = limit;
	// What was used before a reset says nothing of what is used since.
	const reset = hasReset(limit, now);
	const level = reset || used < HIGH ? "ok" : used < 1 ? "high" : "full";
	// Rounded down, so that 100% means all of it; the addition undoes a share such as 0.58 falling just short of 58.
	const percent = Math.floor(used * 100 + 1e-9);
	const words = reset ? t("hasReset") : t("used", percent);
	return (
		<div className={styles.window} data-level={level}>
			<div className={styles.head}>
				<span>{label}</span>
				<span className={styles.quiet} title={resetsAt === null ? undefined : t("resetsAt", resetsAt)}>
					{reset || resetsAt === null ? words : `${words}, ${t("resetsIn", resetsAt - now)}`}
				</span>
			</div>
			{reset ? null : (
				<Meter.Root aria-label={t("meter", name, label)} aria-valuetext={words} value={Math.min(100, percent)}>
					<Meter.Track className={styles.track}>
						<Meter.Indicator className={styles.fill} />
					</Meter.Track>
				</Meter.Root>
			)}
		</div>
	);
}
