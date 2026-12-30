// roam-test: plugins ./plugin
// What a refused archive leaves: its words in the rail, and an icon that can be pressed again. The rail's markup is a
// stand-in here; quick-archive.test.ts proves the real one.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { RailModel, RowMenu } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "../plugin/messages.ts";
import { quickArchivePlugin } from "../plugin/plugin.ts";
import { QuickArchive } from "../plugin/quick-archive.tsx";

type MenuItem = Extract<RowMenu, { readonly kind: "ready" }>["end"][number];

/** A rail whose menus offer an Archive that runs `run`. */
function railWith(run: () => Promise<void>): RailModel {
	const archive: MenuItem = {
		id: "pi.coding.archive",
		title: messages.message("archive", ""),
		icon: "archive",
		danger: false,
		kind: "run",
		run,
	};
	return {
		menus: {
			source: { useFacts: () => ({ kind: "loading" }) },
			levelsOf: ({ workspace }: { readonly workspace: WorkspaceId }) => ({ own: workspace }),
			menu: () => ({ kind: "ready", items: [], end: [archive] }),
		},
	} as unknown as RailModel;
}

it("says why an archive was refused, and archives when pressed again", async () => {
	const page = await componentPage({ as: "owner" });
	const session = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Old chat",
		input: { model: null },
		by: { kind: "plugin", plugin: quickArchivePlugin.name },
	});
	let calls = 0;
	const model = railWith(async () => {
		calls += 1;
		if (calls === 1) throw new Error("still being set up");
	});
	page.render(
		<div data-coding-rail-scroll="">
			<QuickArchive model={model} root={page.team} />
			<div>
				<a data-coding-row={session} href="/">
					Old chat
				</a>
				<button data-coding-more="" type="button">
					Actions
				</button>
			</div>
		</div>,
	);
	await page.user.hover(await page.screen.findByText("Old chat"));
	const icon = await page.screen.findByRole("button", { name: "Archive Old chat" });
	await page.user.click(icon);
	await page.screen.findByText(/still being set up/);
	await page.user.click(icon);
	await page.loaded();
	assert.equal(calls, 2);
	assert.equal(page.screen.queryByText(/still being set up/), null);
});
