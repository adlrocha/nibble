// Close classification shared by the terminal view and its tests.
export function finalTerminalClose(code: number, reason: string): boolean {
	return code === 1000 || (code === 1008 && reason === "forbidden") || (code === 1011 && reason === "unavailable");
}

/** Bounded exponential backoff; a stable connection resets the count, not every brief socket open. */
export function terminalRetryDelay(failures: number): number {
	return Math.min(10_000, 500 * 2 ** Math.min(failures, 10));
}
