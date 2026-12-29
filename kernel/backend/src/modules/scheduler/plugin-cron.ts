import { unknownToMessage } from "@ryot-io/contract/errors";
import type { PluginCron } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import {
	type SandboxExecutionSubject,
	sandboxSubjectUserId,
} from "@ryot-io/contract/modules/scripts/schemas";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import { Cause, Clock, Context, Cron, DateTime, Duration, Effect, Layer, Result } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { AppConfig } from "#platform/config/service";

import { type PluginCronSlot, PluginCronSlots } from "./plugin-cron-slots";

type DueDispatch = PluginCronSlot & { readonly cronSlug: string };

type PluginCronTarget = {
	readonly cronSlug: string;
	readonly pluginId: string;
	readonly installationId: null | string;
};

const MINUTE_MS = Duration.toMillis(Duration.minutes(1));

const PLUGIN_CRON_DISPATCH_CONCURRENCY = 8;

export const pluginCronExecutionId = (
	pluginId: string,
	cronSlug: string,
	scheduledAt: number | string,
) => `plugin-cron-${pluginId.length}-${pluginId}-${cronSlug.length}-${cronSlug}-${scheduledAt}`;

export const privatePluginCronExecutionId = (
	installationId: string,
	cronSlug: string,
	scheduledAt: number | string,
) =>
	`private-plugin-cron-${installationId.length}-${installationId}-${cronSlug.length}-${cronSlug}-${scheduledAt}`;

export class PluginCronService extends Context.Service<PluginCronService>()(
	"@ryot-io/kernel-backend/modules/scheduler/plugin-cron/PluginCronService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const engine = yield* WorkflowEngine;
			const slots = yield* PluginCronSlots;
			const runtime = yield* PluginRuntimeResolver;
			const admission = yield* makeAccountAdmission;

			const resolveTarget = Effect.fn("PluginCronService.resolveTarget")(function* (
				entry: PluginCronTarget,
			) {
				if (entry.installationId === null) {
					const system = yield* runtime.resolveActivePluginCron({
						cronSlug: entry.cronSlug,
						pluginId: entry.pluginId,
					});
					return (
						system && { ...system, subject: { type: "system" } satisfies SandboxExecutionSubject }
					);
				}
				const owned = yield* runtime.resolvePrivatePluginCron({
					cronSlug: entry.cronSlug,
					installationId: entry.installationId,
				});
				return (
					owned && {
						...owned,
						subject: {
							type: "user",
							userId: yield* admission.currentAccount(owned.userId),
						} satisfies SandboxExecutionSubject,
					}
				);
			});

			const dispatch = Effect.fn("PluginCronService.dispatch")(function* <
				const Discard extends boolean,
			>(entry: PluginCronTarget, executionId: string, discard: Discard) {
				const resolved = yield* resolveTarget(entry);
				if (!resolved) {
					yield* Effect.logError("plugin cron target unavailable").pipe(
						Effect.annotateLogs({
							executionId,
							cronSlug: entry.cronSlug,
							pluginId: entry.pluginId,
						}),
					);
					return { status: "notFound" as const };
				}
				const execution = yield* Effect.exit(
					dispatchAdmittedWorkflow(
						engine,
						ScriptExecutionWorkflow,
						sandboxSubjectUserId(resolved.subject),
						{
							discard,
							executionId,
							payload: {
								input: {},
								executionId,
								lane: "background",
								resolutionMode: "exact",
								subject: resolved.subject,
								scriptId: resolved.script.id,
							},
						},
					),
				);
				const result =
					execution._tag === "Success"
						? execution.value
						: {
								logs: [],
								value: null,
								status: "completed" as const,
								error: {
									phase: "execute" as const,
									message: unknownToMessage(Cause.squash(execution.cause)),
								},
							};
				return {
					result,
					cron: resolved.cron,
					status: execution._tag === "Failure" ? ("failed" as const) : ("executed" as const),
				};
			});

			// Starts each run without waiting for it, so a long one never holds up other schedules.
			const dispatchAll = (entries: ReadonlyArray<DueDispatch>) =>
				Effect.forEach(
					entries,
					(entry) => {
						const { cronSlug, pluginId, executionId } = entry;
						return Effect.gen(function* () {
							if (!(yield* slots.claim(entry))) {
								return;
							}
							const { status } = yield* dispatch(entry, executionId, true);
							if (status === "executed") {
								yield* slots.admitted(entry);
							} else if (status === "failed") {
								yield* Effect.logError("plugin cron execution failed");
							}
						}).pipe(
							Effect.catchCause((cause) => Effect.logError("plugin cron dispatch failed", cause)),
							Effect.annotateLogs({ cronSlug, pluginId, executionId }),
						);
					},
					{ discard: true, concurrency: PLUGIN_CRON_DISPATCH_CONCURRENCY },
				);

			const slotDispatches = Effect.fnUntraced(function* (
				slotOf: (schedule: Cron.Cron) => null | number,
			) {
				const slotFor = Effect.fnUntraced(function* (entry: {
					readonly cron: PluginCron;
					readonly packageId: string;
				}) {
					const schedule =
						"cron" in entry.cron.schedule
							? entry.cron.schedule.cron
							: config.scheduler.infrequentCronJobsSchedule;
					const parsed = Cron.parse(schedule, config.timezone);
					if (Result.isFailure(parsed)) {
						yield* Effect.logWarning("plugin cron schedule invalid").pipe(
							Effect.annotateLogs({
								schedule,
								cronSlug: entry.cron.slug,
								packageId: entry.packageId,
							}),
						);
						return null;
					}
					return slotOf(parsed.success);
				});
				const dispatchesOf = <
					Entry extends { readonly cron: PluginCron; readonly packageId: string },
				>(
					entries: ReadonlyArray<Entry>,
					target: (entry: Entry) => PluginCronTarget,
					executionId: (entry: Entry, slot: number | string) => string,
				) =>
					Effect.forEach(
						entries,
						Effect.fnUntraced(function* (entry) {
							const slot = yield* slotFor(entry);
							return slot === null
								? []
								: [
										{
											...target(entry),
											target: executionId(entry, ""),
											executionId: executionId(entry, slot),
											slot: DateTime.toDateUtc(DateTime.makeUnsafe(slot)),
										} satisfies DueDispatch,
									];
						}),
					).pipe(Effect.map((dispatches) => dispatches.flat()));
				const system = yield* dispatchesOf(
					yield* runtime.listSystemCronSchedules(),
					(entry) => ({
						installationId: null,
						pluginId: entry.pluginId,
						cronSlug: entry.cron.slug,
					}),
					(entry, slot) => pluginCronExecutionId(entry.pluginId, entry.cron.slug, slot),
				);
				const owned = yield* dispatchesOf(
					yield* runtime.listPrivateCronSchedules(),
					(entry) => ({
						pluginId: entry.pluginId,
						cronSlug: entry.cron.slug,
						installationId: entry.installationId,
					}),
					(entry, slot) =>
						privatePluginCronExecutionId(entry.installationId, entry.cron.slug, slot),
				);
				return [...system, ...owned];
			});

			const dispatchDue = Effect.fn("PluginCronService.dispatchDue")(function* (
				scheduledAt: number,
			) {
				yield* dispatchAll(
					yield* slotDispatches((schedule) =>
						Cron.next(schedule, scheduledAt - MINUTE_MS).getTime() === scheduledAt
							? scheduledAt
							: null,
					),
				);
			});

			const dispatchMissed = Effect.fn("PluginCronService.dispatchMissed")(function* (now: number) {
				yield* dispatchAll(yield* slotDispatches((schedule) => Cron.prev(schedule, now).getTime()));
			});

			const trigger = Effect.fn("PluginCronService.trigger")(function* (
				pluginId: PluginId,
				cronSlug: string,
				parentExecutionId: string,
			) {
				const executionId = pluginCronExecutionId(pluginId, cronSlug, parentExecutionId);
				const dispatched = yield* dispatch(
					{ cronSlug, pluginId, installationId: null },
					executionId,
					false,
				);
				return dispatched.status === "notFound"
					? { cronSlug, pluginId, status: "notFound" as const }
					: {
							cronSlug,
							pluginId,
							executionId,
							result: dispatched.result,
							status: dispatched.status,
						};
			});

			return { trigger, dispatchDue, dispatchMissed };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const PluginCronSchedulerLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const config = yield* AppConfig;
		if (config.scheduler.disableDispatchers) {
			yield* Effect.logInfo("plugin cron scheduler disabled");
			return;
		}

		const crons = yield* PluginCronService;
		const startedAt = yield* Clock.currentTimeMillis;
		// One minute at a time and none left out: a cron never returns to a slot before its last one.
		yield* Effect.gen(function* () {
			yield* crons.dispatchMissed(startedAt).pipe(
				Effect.catchCauseIf(
					(cause) => !Cause.hasInterruptsOnly(cause),
					(cause) => Effect.logError("missed plugin cron dispatch failed", cause),
				),
			);
			for (
				let scheduledAt = Math.ceil(startedAt / MINUTE_MS) * MINUTE_MS;
				;
				scheduledAt += MINUTE_MS
			) {
				yield* Effect.sleep(
					Duration.millis(Math.max(0, scheduledAt - (yield* Clock.currentTimeMillis))),
				);
				yield* crons.dispatchDue(scheduledAt).pipe(
					Effect.catchCauseIf(
						(cause) => !Cause.hasInterruptsOnly(cause),
						(cause) => Effect.logError("plugin cron dispatch failed", cause),
					),
				);
			}
		}).pipe(Effect.forkScoped);
	}),
);
