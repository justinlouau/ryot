import {
	type createTestRyotClock,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";
import type { ComponentType } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { fitnessCatalogs } from "./test-text";

export const documentText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export const itemAt = <Item>(items: readonly Item[], index: number): Item => {
	const item = items[index];
	assert(item !== undefined, `Expected an item at index ${index}`);
	return item;
};

export const mountAnalyticsPage = (
	clock: ReturnType<typeof createTestRyotClock>,
	Component: ComponentType,
	timeZone = TimeZone.make("America/New_York"),
) =>
	mountPluginPage(Component, {
		catalogs: fitnessCatalogs,
		bootstrap: clock.bootstrap,
		location: routeLocation("/v/analytics"),
		queryExecution: () => ({ timeZone, weekStart: 1, now: clock.now() }),
		page: {
			...savedViewPageContext({
				settings: {},
				savedViewId: "analytics",
				rendererName: "analytics",
				view: { icon: "chart", name: "Analytics" },
			}),
			contributors: [
				pluginContributor({
					name: "Fitness",
					pluginId: "fitness-owner",
					packageId: PLUGIN_PACKAGE_ID,
				}),
			],
		},
	});
