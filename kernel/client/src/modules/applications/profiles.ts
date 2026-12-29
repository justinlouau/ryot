import type {
	AppChange,
	AppDirectory,
	AppProfile,
} from "@ryot-io/contract/modules/applications/profiles";
import { Effect } from "effect";

import { readAppId } from "#/api/application-id";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { START_HREF } from "#/modules/shell/destinations";

export const launchHref = (app: AppProfile) =>
	app.isDefault ? START_HREF : START_HREF + "?app=" + encodeURIComponent(app.id);
export const currentApp = ({ apps }: AppDirectory) => {
	const id = readAppId();
	return apps.find((app) => (id === null ? app.isDefault : app.id === id));
};
export const directoryQuery = defineKernelQuery(({ hostServices }) =>
	runHostGroup(hostServices, "applications", (group) => group.appDirectory()),
);

export const changeAppMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<AppChange>) =>
		runHostGroup(hostServices, "applications", (group) => group.changeApp({ payload: input })).pipe(
			Effect.ensuring(client.mutationCompleted.refresh),
		),
);
