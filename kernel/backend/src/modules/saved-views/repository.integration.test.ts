import { expect } from "bun:test";

import { PluginId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { definitionSavedView } from "#schema/tables/definitions";
import { seedPluginRevision } from "#testing/plugin-revision";

import { SavedViewsRepository } from "./repository";

withLayer(() => SavedViewsRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer))).effect(
	"finds exact kernel and plugin definition owners",
	() =>
		Effect.gen(function* () {
			const repository = yield* SavedViewsRepository;
			const userId = UserId.make("owner");
			const pluginId = PluginId.make("owner-1");
			const pluginRevisionId = "views-revision";
			yield* seedPluginRevision({
				pluginId,
				userIds: [userId],
				revisionId: pluginRevisionId,
				packageId: PluginPackageId.make("test/owner"),
			});
			const view = {
				icon: "box",
				position: 0,
				slug: "same",
				settings: {},
				sortOrder: 0,
				renderer: { kind: "kernel", name: "entity-browser" },
			} as const;
			yield* (yield* DatabaseSession).run((db) =>
				db.insert(definitionSavedView).values([
					{ ...view, name: { key: "test.view", namespace: "kernel" } },
					{ ...view, pluginRevisionId, name: { key: "test.view", namespace: pluginId } },
				]),
			);
			const kernel = yield* repository.findByReference(userId, { slug: "same", kind: "kernel" });
			const plugin = yield* repository.findByReference(userId, {
				pluginId,
				slug: "same",
				kind: "plugin",
			});
			expect([kernel?.isBuiltin, kernel?.pluginId, kernel?.name]).toEqual([
				true,
				null,
				{ key: "test.view", namespace: "kernel" },
			]);
			expect([plugin?.isBuiltin, plugin?.pluginId]).toEqual([true, "owner-1"]);
		}),
);
