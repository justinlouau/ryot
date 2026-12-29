import { expect } from "bun:test";

import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Context, Effect, Layer, Ref } from "effect";

import { DataImportAdmission } from "#modules/imports/data-admission";
import { IngestionExecution } from "#modules/imports/execution-service";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { IngestionRetirement } from "#modules/imports/retirement-service";
import { ImportsService } from "#modules/imports/service";
import { OAuthConnectionsService } from "#modules/oauth-connections/service";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { makePluginRuntimeResolverTestLayer } from "#modules/plugins/catalog/runtime-resolver.test-support";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import { databaseLayer, type MockOverrides } from "#testing/effect";
import { makeWorkflowEngineTestLayer } from "#testing/workflow-engine.test-support";

import { IntegrationsRepository } from "./repository";
import { IntegrationsService } from "./service";

const userId = UserId.make("user-1");
const importRunId = ImportRunId.make("run-1");
const integrationId = IntegrationId.make("integration-1");
const mockRepository = Layer.mock(IntegrationsRepository);

class FakeAutoDisableClaims extends Context.Service<
	FakeAutoDisableClaims,
	{ readonly calls: Effect.Effect<ReadonlyArray<string>> }
>()(
	"@ryot-io/kernel-backend/modules/integrations/disable-claim.integration.test/FakeAutoDisableClaims",
) {}

const makeLayer = (
	repository: (
		record: (call: string) => Effect.Effect<void>,
	) => MockOverrides<typeof mockRepository>,
) =>
	IntegrationsService.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				databaseLayer,
				Layer.mock(DataImportAdmission)({}),
				Layer.mock(IntegrationIngestion)({}),
				makeImportsRepositoryTestLayer(),
				Layer.mock(IngestionExecution)({}),
				Layer.mock(IngestionRetirement)({}),
				Layer.mock(IngestionReadinessService)({}),
				entitlementsLayer([]),
				SourceCatalog.layer.pipe(Layer.provide(databaseLayer)),
				makePluginRuntimeResolverTestLayer(),
				Layer.mock(ImportsService, {}),
				Layer.mock(OAuthConnectionsService, {}),
				makeWorkflowEngineTestLayer(),
				JobQueue.layer.pipe(Layer.provide(databaseLayer)),
				Layer.unwrap(
					Effect.gen(function* () {
						const calls = yield* Ref.make<ReadonlyArray<string>>([]);
						return Layer.merge(
							Layer.succeed(FakeAutoDisableClaims, { calls: Ref.get(calls) }),
							mockRepository(repository((call) => Ref.update(calls, (all) => [...all, call]))),
						);
					}),
				),
			),
		),
	);

withLayer(() =>
	makeLayer(() => ({
		hasAutoDisableClaim: () => Effect.succeed(true),
		insertAutoDisableClaim: () => Effect.die("retry inserted the claim again"),
		disableForUserIfEnabled: () => Effect.die("retry attempted the transition again"),
	})),
).effect("recognizes a committed auto-disable claim when its activity retries", () =>
	Effect.gen(function* () {
		const service = yield* IntegrationsService;
		expect(yield* service.disableIfEnabled(userId, integrationId, importRunId)).toBe(true);
	}),
);

withLayer(() =>
	makeLayer((record) => ({
		hasAutoDisableClaim: () => Effect.succeed(false),
		disableForUserIfEnabled: () => record("disable").pipe(Effect.as(true)),
		insertAutoDisableClaim: (input) => record(`claim:${input.importRunId}`),
	})),
).effect("persists the winning transition claim atomically", () =>
	Effect.gen(function* () {
		const service = yield* IntegrationsService;
		expect(yield* service.disableIfEnabled(userId, integrationId, importRunId)).toBe(true);
		expect(yield* (yield* FakeAutoDisableClaims).calls).toEqual(["disable", "claim:run-1"]);
	}),
);

withLayer(() =>
	makeLayer((record) => ({
		disableForUserIfEnabled: () => Effect.succeed(false),
		hasAutoDisableClaim: () => record("check").pipe(Effect.as(false)),
		insertAutoDisableClaim: () => Effect.die("losing run inserted a claim"),
	})),
).effect("does not claim a transition won by another run", () =>
	Effect.gen(function* () {
		const service = yield* IntegrationsService;
		expect(yield* service.disableIfEnabled(userId, integrationId, importRunId)).toBe(false);
		expect(yield* (yield* FakeAutoDisableClaims).calls).toEqual(["check", "check"]);
	}),
);
