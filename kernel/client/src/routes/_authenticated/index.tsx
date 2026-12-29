import { createFileRoute, redirect } from "@tanstack/react-router";
import { Effect } from "effect";

import { runHostGroup } from "#/host-services";
import { currentApp } from "#/modules/applications/profiles";
import { HOME_HREF, startPage } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/")({
	beforeLoad: ({ context, location, abortController }) =>
		context.runtime.runPromise(
			runHostGroup(context.hostServices, "applications", (group) =>
				Effect.all([group.arrangement(), group.appDirectory()], { concurrency: "unbounded" }),
			).pipe(
				Effect.match({
					onFailure: () => HOME_HREF,
					onSuccess: ([arrangement, directory]) =>
						startPage(arrangement, currentApp(directory)?.start),
				}),
				Effect.map((page) => {
					throw redirect({ replace: true, href: page + location.searchStr });
				}),
			),
			{ signal: abortController.signal },
		),
});
