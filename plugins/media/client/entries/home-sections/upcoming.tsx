import { useLocalToday } from "@ryot-io/plugin-client-sdk/react";

import { UpcomingSection } from "../../home/upcoming-rail";
import { useMediaMessages } from "../../messages";

export default function MediaUpcomingSection() {
	const text = useMediaMessages();
	return (
		<UpcomingSection
			today={useLocalToday()}
			placement={{ kind: "section", empty: text("home.upcoming.empty") }}
		/>
	);
}
