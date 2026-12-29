import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { parseVersion } from "@ryot-io/contract/modules/system/version";
import { compareStable } from "@ryot-io/release-notes/version";
import { Effect } from "effect";

import { AuthService } from "#modules/accounts/auth/service";

import { ReleaseNotesCatalog } from "./catalog";

export const makeReleaseNotesService = Effect.gen(function* () {
	const auth = yield* AuthService;
	const catalog = yield* ReleaseNotesCatalog;

	const seenVersion = (user: CurrentUserValue) =>
		Effect.map(auth.getReleaseNotesSeenVersion(user.id), (version) =>
			version === null ? undefined : parseVersion(version),
		);

	const list = Effect.succeed({ releases: catalog });

	const unseen = Effect.fn("ReleaseNotesService.unseen")(function* (user: CurrentUserValue) {
		const seen = yield* seenVersion(user);
		return {
			releases: catalog.filter((release) => {
				const version = parseVersion(release.version);
				return version !== undefined && (seen === undefined || compareStable(version, seen) > 0);
			}),
		};
	});

	const markSeen = Effect.fn("ReleaseNotesService.markSeen")(function* (
		user: CurrentUserValue,
		version: string,
	) {
		const next = parseVersion(version);
		if (next === undefined || !catalog.some((release) => release.version === version)) {
			return;
		}
		const seen = yield* seenVersion(user);
		if (seen === undefined || compareStable(next, seen) > 0) {
			yield* auth.setReleaseNotesSeenVersion(user.id, version);
		}
	});

	return { list, unseen, markSeen };
});
