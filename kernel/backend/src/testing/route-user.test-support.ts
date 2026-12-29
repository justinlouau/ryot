import { UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";

export const routeUser = {
	image: null,
	name: "User",
	id: UserId.make("user-1"),
	email: "user@example.com",
	accountUserId: UserId.make("user-1"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		disableIntegrations: false,
		ratingScale: "hundred" as const,
	},
};
