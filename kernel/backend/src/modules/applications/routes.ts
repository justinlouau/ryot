import {
	AuthorizationContext,
	CurrentUser,
	type CurrentUserValue,
} from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { ApplicationActionUnavailable } from "@ryot-io/contract/modules/applications/schemas";
import { isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { requestContentRestricted } from "#platform/http/content-restriction";

import { ApplicationsService } from "./service";

const privateHandler = <A, E, R>(
	use: (service: ApplicationsService["Service"], user: CurrentUserValue) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const authorization = yield* AuthorizationContext;
		if (!isFirstPartyCredential(authorization.credential)) {
			return yield* new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });
		}
		return yield* use(yield* ApplicationsService, yield* CurrentUser);
	}).pipe(dieOnDbError);

export const ApplicationsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"applications",
	(handlers) =>
		handlers
			.handle("appDirectory", () => privateHandler((service, user) => service.appDirectory(user)))
			.handle("exportTemplate", ({ query }) =>
				privateHandler((service, user) => service.exportTemplate(user, query.trackerId)),
			)
			.handle("previewTemplate", ({ payload }) =>
				privateHandler((service, user) => service.previewTemplate(user, payload)),
			)
			.handle("applyTemplate", ({ payload }) =>
				privateHandler((service, user) => service.applyTemplate(user, payload)),
			)
			.handle("changeApp", ({ payload }) =>
				privateHandler((service, user) => service.changeApp(user, payload)),
			)
			.handle("journal", () =>
				privateHandler((service, user) =>
					Effect.gen(function* () {
						return yield* service.journal(user, {
							authorization: yield* AuthorizationContext,
							restricted: yield* requestContentRestricted,
						});
					}),
				),
			)
			.handle("history", ({ query }) =>
				privateHandler((service, user) => service.history(user.id, query)),
			)
			.handle("editForms", ({ payload }) =>
				privateHandler((service, user) => service.edit(user, payload)),
			)
			.handle("pinAction", ({ payload }) =>
				privateHandler((service, user) => service.edit(user, payload)),
			)
			.handle("searchTrackers", ({ query }) =>
				privateHandler((service, user) => service.searchTrackers(user, query)),
			)
			.handle("designAccess", ({ query }) =>
				privateHandler((service, user) => service.designAccess(user, query.trackerId)),
			)
			.handle("setDesignAccess", ({ payload }) =>
				privateHandler((service, user) => service.setDesignAccess(user, payload)),
			)
			.handle("trackerAccess", ({ query }) =>
				privateHandler((service, user) => service.trackerAccess(user, query.entryId)),
			)
			.handle("setTrackerAccess", ({ payload }) =>
				privateHandler((service, user) => service.setTrackerAccess(user, payload)),
			)
			.handle("trackers", () => privateHandler((service, user) => service.trackers(user)))
			.handle("photo", ({ query }) => privateHandler((service, user) => service.photo(user, query)))
			.handle("uploadPhoto", ({ payload }) =>
				privateHandler((service, user) => service.uploadPhoto(user, payload)),
			)
			.handle("trackerPage", ({ query }) =>
				privateHandler((service, user) => service.trackerPage(user, query)),
			)
			.handle("previewTracker", ({ payload }) =>
				privateHandler((service, user) => service.previewTracker(user, payload, "owner")),
			)
			.handle("applyTracker", ({ payload }) =>
				privateHandler((service, user) => service.commitTracker(user, payload, "owner")),
			)
			.handle("addJournalNote", ({ payload }) =>
				privateHandler((service, user) => service.commitTracker(user, payload, "owner")),
			)
			.handle("writeTracker", ({ payload }) =>
				privateHandler((service, user) => service.commitTracker(user, payload, "owner")),
			)
			.handle("get", () => privateHandler((service, user) => service.get(user)))
			.handle("replaceSelection", ({ payload }) =>
				privateHandler((service, user) => service.edit(user, payload)),
			)
			.handle("pagePreference", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.pagePreference(user, query.href)
						.pipe(dieOnDbError);
				}),
			)
			.handle("updatePagePreference", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.updatePagePreference(user, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("arrangement", () => privateHandler((service, user) => service.arrangement(user)))
			.handle("replaceHome", ({ payload }) =>
				privateHandler((service, user) => service.edit(user, payload)),
			)
			.handle("revertChange", ({ payload }) =>
				privateHandler((service, user) => service.revertChange(user, payload)),
			)
			.handle("actionOptions", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const authorization = yield* AuthorizationContext;
					return yield* (yield* ApplicationsService)
						.actionOptions(user, query, authorization, yield* requestContentRestricted)
						.pipe(dieOnDbError);
				}),
			)
			.handle("invokeAction", ({ payload }) =>
				privateHandler((service, user) =>
					Effect.gen(function* () {
						const request = yield* HttpServerRequest.HttpServerRequest;
						return yield* service.invokeAction(user, payload, {
							headers: request.headers,
							credentialTarget: { method: request.method },
						});
					}),
				),
			),
);
