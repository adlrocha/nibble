// What a saved link is called in Pi, whoever saves it: the owner in the app or an agent.

/** A link's thing name: its note, else the URL's host and path. */
export function nameOf(url: string, note: string | undefined): string {
	if (note !== undefined && note.trim().length > 0) return note.trim().slice(0, 80);
	try {
		const parsed = new URL(url);
		return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname}`.slice(0, 80);
	} catch {
		return url.slice(0, 80);
	}
}
