import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { layer, withLayer } from "@ryot-io/testing/effect-test";
import { Context, Deferred, Duration, Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import { Broadcast, broadcastStatement } from "#platform/broadcast";
import { DatabaseSession } from "#platform/db/session";
import { awaitBroadcastListening } from "#testing/broadcast";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import {
	makePluginCatalogHub,
	PluginCatalogHub,
	PluginCatalogInvalidator,
	PluginCatalogInvalidatorLive,
	pluginInvalidationSubscriber,
} from "./events";

const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const connectedFrame = (userId: string) =>
	`event: connected\ndata: {"version":"version-${userId}"}\n\n`;

const hubLayer = Layer.sync(PluginCatalogHub, () =>
	makePluginCatalogHub((userId) => Effect.succeed(`version-${userId}`)),
);

const harness = withLayer(hubLayer);

harness.effect("broadcasts to every subscribed user and closes queues with their scope", () =>
	Effect.gen(function* () {
		const hub = yield* PluginCatalogHub;
		const firstUser = UserId.make("user-1");
		const secondUser = UserId.make("user-2");
		const released = yield* Effect.scoped(
			Effect.gen(function* () {
				const first = yield* hub.subscribe(firstUser);
				const second = yield* hub.subscribe(secondUser);
				expect(decode(yield* Queue.take(first))).toBe(connectedFrame("user-1"));
				expect(decode(yield* Queue.take(second))).toBe(connectedFrame("user-2"));

				yield* hub.broadcastAll();
				expect(decode(yield* Queue.take(first))).toBe("event: catalog-invalidated\ndata:\n\n");
				expect(decode(yield* Queue.take(second))).toBe("event: catalog-invalidated\ndata:\n\n");
				return first;
			}),
		);

		expect(yield* Queue.offer(released, new Uint8Array())).toBe(false);
	}),
);

harness.effect("emits a heartbeat after 25 seconds", () =>
	Effect.gen(function* () {
		const hub = yield* PluginCatalogHub;
		const messages = yield* Queue.unbounded<string>();
		const fiber = yield* hub.stream(UserId.make("user-1")).pipe(
			Stream.runForEach((message) => Queue.offer(messages, decode(message))),
			Effect.forkChild,
		);
		expect(yield* Queue.take(messages)).toBe(connectedFrame("user-1"));
		yield* TestClock.adjust("25 seconds");
		expect(yield* Queue.take(messages)).toBe(": ping\n\n");
		yield* Fiber.interrupt(fiber);
	}),
);

const invalidatedFrame = "event: catalog-invalidated\ndata:\n\n";

class VersionReads extends Context.Service<
	VersionReads,
	{ readonly started: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
>()("@ryot-io/kernel-backend/modules/plugins/catalog/events.integration.test/VersionReads") {}

const gatedHubLayer = Layer.effect(
	PluginCatalogHub,
	Effect.map(VersionReads, ({ started, release }) =>
		makePluginCatalogHub((userId) =>
			Deferred.succeed(started, undefined).pipe(
				Effect.andThen(Deferred.await(release)),
				Effect.as(`version-${userId}`),
			),
		),
	),
).pipe(
	Layer.provideMerge(
		Layer.effect(
			VersionReads,
			Effect.all({ started: Deferred.make<void>(), release: Deferred.make<void>() }),
		),
	),
);

withLayer(gatedHubLayer).effect(
	"queues an invalidation published while the connected version is read",
	() =>
		Effect.scoped(
			Effect.gen(function* () {
				const hub = yield* PluginCatalogHub;
				const { started, release } = yield* VersionReads;
				const userId = UserId.make("user-1");
				const subscription = yield* Effect.forkChild(hub.subscribe(userId));
				yield* Deferred.await(started);
				yield* hub.broadcast(userId);
				yield* Deferred.succeed(release, undefined);
				const queue = yield* Fiber.join(subscription);

				expect(decode(yield* Queue.take(queue))).toBe(invalidatedFrame);
				expect(decode(yield* Queue.take(queue))).toBe(connectedFrame("user-1"));
			}),
		),
);

const deliveryLayer = Layer.mergeAll(
	PluginCatalogInvalidatorLive,
	pluginInvalidationSubscriber,
).pipe(
	Layer.provideMerge(hubLayer),
	Layer.provideMerge(Layer.effect(Broadcast, Broadcast.make)),
	Layer.provideMerge(isolatedDatabaseLayer("plugin_catalog_events")),
);

const nextFrame = (queue: Queue.Queue<Uint8Array>) =>
	Queue.take(queue).pipe(Effect.map(decode), Effect.timeout(Duration.seconds(5)));

const streams = Effect.gen(function* () {
	const hub = yield* PluginCatalogHub;
	const first = yield* hub.subscribe(UserId.make("user-1"));
	const second = yield* hub.subscribe(UserId.make("user-2"));
	yield* Queue.take(first);
	yield* Queue.take(second);
	return { first, second };
});

layer(deliveryLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"delivers a user invalidation only to that user's streams once its transaction commits",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* awaitBroadcastListening;
					const invalidator = yield* PluginCatalogInvalidator;
					const database = yield* DatabaseSession;
					const { first, second } = yield* streams;

					yield* database.transaction(invalidator.user(UserId.make("user-1")));

					expect(yield* nextFrame(first)).toBe(invalidatedFrame);
					expect(Option.isNone(yield* Queue.poll(second))).toBe(true);
				}),
			),
	);

	test.effect("sends nothing when the transaction rolls back", () =>
		Effect.scoped(
			Effect.gen(function* () {
				yield* awaitBroadcastListening;
				const invalidator = yield* PluginCatalogInvalidator;
				const database = yield* DatabaseSession;
				const { first, second } = yield* streams;
				const rolledBack = yield* Effect.exit(
					database.transaction(invalidator.all.pipe(Effect.andThen(Effect.fail("abort")))),
				);
				expect(rolledBack._tag).toBe("Failure");

				yield* database.transaction(invalidator.user(UserId.make("user-1")));

				expect(yield* nextFrame(first)).toBe(invalidatedFrame);
				expect(Option.isNone(yield* Queue.poll(second))).toBe(true);
			}),
		),
	);

	test.effect("ignores a malformed message", () =>
		Effect.scoped(
			Effect.gen(function* () {
				yield* awaitBroadcastListening;
				const database = yield* DatabaseSession;
				const invalidator = yield* PluginCatalogInvalidator;
				const { first, second } = yield* streams;

				yield* database.run((db) => db.execute(broadcastStatement("plugin-catalog", "malformed")));
				yield* invalidator.user(UserId.make("user-1"));
				expect(yield* nextFrame(first)).toBe(invalidatedFrame);
				expect(Option.isNone(yield* Queue.poll(first))).toBe(true);
				expect(Option.isNone(yield* Queue.poll(second))).toBe(true);
			}),
		),
	);
});
