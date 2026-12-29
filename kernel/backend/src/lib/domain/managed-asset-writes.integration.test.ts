import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@ryot-io/testing/effect-test";
import { Effect, Exit } from "effect";

import {
	makeManagedAssetReferenceLocker,
	ManagedAssetReferenceRejected,
	type OwnedManagedAssetPropertyRecord,
} from "#lib/domain/managed-asset-writes";
import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { DatabaseSession } from "#platform/db/session";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

const assetSchema: PropertySchema = { fields: { image: managedAssetProperty } };

const newUserId = () => UserId.make(crypto.randomUUID());

const record = (
	ownerUserId: null | UserId,
	locator: ManagedAssetLocator,
): OwnedManagedAssetPropertyRecord => ({
	ownerUserId,
	propertiesSchema: assetSchema,
	properties: { image: locator },
});

const lock = (records: ReadonlyArray<OwnedManagedAssetPropertyRecord>) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const assetReferences = yield* makeManagedAssetReferenceLocker;
		return yield* session.transaction(assetReferences.lock(records)).pipe(Effect.exit);
	});

layer(isolatedDatabaseLayer("managed_asset_writes"))((test) => {
	test.effect("rejects a locator without a managed asset row", () =>
		Effect.gen(function* () {
			const owner = newUserId();
			assertExitFails(
				yield* lock([record(owner, { type: "local", key: `permanent/${owner}_missing.png` })]),
				new ManagedAssetReferenceRejected(),
			);
		}),
	);

	test.effect("lets an update keep a saved locator without a managed asset row", () =>
		Effect.gen(function* () {
			const owner = newUserId();
			const missing = record(owner, { type: "s3", key: `legacy/${owner}.png` });
			const foreign = record(owner, yield* insertManagedAsset(newUserId()));
			const before = missing.properties;
			assert(Exit.isSuccess(yield* lock([{ ...missing, before }])));
			for (const rejected of [
				{ ...foreign, before },
				{ ...missing, before: foreign.properties },
				{ ...foreign, before: foreign.properties },
			]) {
				assertExitFails(yield* lock([rejected]), new ManagedAssetReferenceRejected());
			}
		}),
	);

	test.effect("rejects a mixed-owner batch when the unowned record carries a locator", () =>
		Effect.gen(function* () {
			const owner = newUserId();
			const owned = yield* insertManagedAsset(owner);
			const shared = yield* insertManagedAsset(owner);
			assertExitFails(
				yield* lock([record(owner, owned), record(null, shared)]),
				new ManagedAssetReferenceRejected(),
			);
		}),
	);

	test.effect("accepts a batch whose records all share the asset owner", () =>
		Effect.gen(function* () {
			const owner = newUserId();
			const first = yield* insertManagedAsset(owner);
			const second = yield* insertManagedAsset(owner);
			assert(Exit.isSuccess(yield* lock([record(owner, first), record(owner, second)])));
		}),
	);
});
