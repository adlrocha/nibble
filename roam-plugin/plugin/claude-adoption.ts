// Compensates a failed mapping write by removing the wrapper just made, keeping discovery idempotent.
import type { ClaudeSessionId } from "./claude-contract.ts";

export async function persistClaudeMapping({
	make,
	put,
	remove,
}: {
	make(): Promise<ClaudeSessionId>;
	put(thing: ClaudeSessionId): Promise<void>;
	remove(thing: ClaudeSessionId): Promise<void>;
}): Promise<ClaudeSessionId> {
	const thing = await make();
	try {
		await put(thing);
	} catch (error) {
		await remove(thing).catch(() => {});
		throw error;
	}
	return thing;
}
