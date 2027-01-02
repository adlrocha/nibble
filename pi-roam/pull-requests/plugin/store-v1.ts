// The tables that later versions changed, as version 1 of the app stored them. Stores of that version migrate from
// here, so nothing in this file changes, and it takes no shape from the contract, which does.
import { arr, EpochMs, int, json, nul, obj, oneOf, opt, str, union, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { pullsPlugin } from "./plugin.ts";

const Comment = obj({
	path: str({ min: 1, max: 4096 }),
	side: oneOf("old", "new"),
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	quote: arr(str({ max: 4_000 }), { min: 1, max: 50 }),
	headSha: str({ min: 1, max: 64 }),
	id: str(),
	body: str({ min: 1, max: 8_000 }),
	at: EpochMs,
	sentAt: union([EpochMs, nul()]),
});
const Viewed = obj({ path: str(), digest: str() });
const CodeRef = obj({ path: str(), hunk: union([int({ min: 0 }), nul()]), label: str() });
const Explanation = obj({
	agent: union([str(), nul()]),
	headSha: str(),
	intent: str(),
	steps: arr(obj({ title: str(), detail: str(), refs: arr(CodeRef) })),
	behaviors: arr(obj({ title: str(), before: str(), after: str(), refs: arr(CodeRef), tests: arr(str()) })),
	concerns: arr(obj({ text: str(), refs: arr(CodeRef) })),
	rules: arr(obj({ rule: str(), status: oneOf("tension", "violated"), detail: str(), refs: arr(CodeRef) })),
	impact: union([str(), nul()]),
	unexplained: arr(CodeRef),
});

export const ReviewsV1 = pullsPlugin.table("reviews", {
	version: 1,
	columns: {
		pull: str(),
		comments: json(arr(Comment), { version: 1 }),
		viewed: json(arr(Viewed), { version: 1 }),
		session: opt(WorkspaceId),
	},
	key: ["pull"],
});
export const ExplanationsV1 = pullsPlugin.table("explanations", {
	version: 1,
	columns: { pull: str(), explanation: json(Explanation, { version: 1 }) },
	key: ["pull"],
});
