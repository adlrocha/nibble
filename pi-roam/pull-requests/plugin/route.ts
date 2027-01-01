// The app's piece of the address: nothing for the list, `owner/name/number` for a pull request.
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { PullKey } from "./contract.ts";

const NAME = /^[A-Za-z0-9_.-]+$/;

export const pullRoute: RouteShape<PullKey | null> = {
	parse: ([owner, name, number, ...inner]) => {
		if (owner === undefined) return { value: null, inner: [] };
		if (name === undefined || number === undefined || inner.length > 0) return undefined;
		if (!NAME.test(owner) || !NAME.test(name) || !/^[1-9]\d{0,8}$/.test(number)) return undefined;
		return { value: { repository: `${owner}/${name}`, number: Number(number) }, inner };
	},
	format: (pull) => (pull === null ? [] : [...pull.repository.split("/"), String(pull.number)]),
};
