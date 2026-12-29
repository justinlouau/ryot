import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import { currentApp, directoryQuery } from "#/modules/applications/profiles";

export const useHomeProfile = (readOnly: boolean) => {
	const directory = useRyotQuery(directoryQuery);
	const profile = directory.data && currentApp(directory.data);
	return {
		id: profile?.id,
		start: profile?.start,
		isPending: directory.isPending,
		readOnly: readOnly || profile?.readOnly === true,
		isPersonal: profile === undefined || profile.isDefault,
	};
};
