import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { TrackerList } from "#/modules/trackers/tracker-list";

export const Route = createFileRoute("/_authenticated/settings/trackers")({
	component: TrackersRoute,
});

function TrackersRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.trackers.title"))}
			actions={
				<Link to="/trackers/new" className={buttonClassName("primary", "md")}>
					<AppIcon name="plus" />
					{t(kernelMessage("client.trackers.new"))}
				</Link>
			}
		>
			<TrackerList readOnly={readOnly} />
		</SettingsFrame>
	);
}
