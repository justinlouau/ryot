import { Layer } from "effect";

import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";

import { PluginCronSchedulerLive, PluginCronService } from "./plugin-cron";
import { PluginCronSlots } from "./plugin-cron-slots";

export const PluginCronServiceLive = PluginCronService.layer.pipe(
	Layer.provide(Layer.merge(PluginRuntimeResolverLive, PluginCronSlots.layer)),
);

export const PluginCronSchedulerProvidedLive = PluginCronSchedulerLive.pipe(
	Layer.provide(PluginCronServiceLive),
);
