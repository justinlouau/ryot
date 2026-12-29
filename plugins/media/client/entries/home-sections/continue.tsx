import { useLocalToday, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import {
	ContinueRail,
	IN_PROGRESS,
	libraryStateQuery,
	NotStartedRail,
} from "../../home/continue-rail";

export default function MediaContinueSection() {
	return (
		<ContinueRail
			today={useLocalToday()}
			result={useRyotQuery(libraryStateQuery, IN_PROGRESS)}
			placement={{ kind: "section", empty: <NotStartedRail /> }}
		/>
	);
}
