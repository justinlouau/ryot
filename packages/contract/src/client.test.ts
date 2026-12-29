import { expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { makeContractClient } from "./client";

const arrangement = {
	active: [],
	catalog: [],
	revision: 1,
	selection: null,
	applicationId: "application",
};

const readArrangement = (body: unknown, status = 200) =>
	Effect.gen(function* () {
		const client = yield* makeContractClient("https://ryot.example");
		return yield* client.applications.arrangement();
	}).pipe(
		Effect.provideService(
			HttpClient.HttpClient,
			HttpClient.make((request) =>
				Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status }))),
			),
		),
	);

it.effect("ignores fields that a newer server added", () =>
	Effect.gen(function* () {
		const destination = {
			slug: "",
			search: [],
			name: "Books",
			packageId: null,
			icon: "book-open",
			installationId: null,
			href: "/collections",
			kind: "view" as const,
			key: "kernel:collections",
		};
		const read = yield* readArrangement({
			...arrangement,
			added: true,
			catalog: [{ ...destination, added: true }],
		});
		expect(read).toEqual({ ...arrangement, catalog: [destination] });

		const conflict = {
			_tag: "ApplicationConflict" as const,
			reason: { code: "application-stale" as const },
		};
		const error = yield* Effect.flip(readArrangement({ ...conflict, added: true }, 409));
		expect(error).toMatchObject(conflict);
	}),
);

it.effect("rejects a response that lacks a field", () =>
	Effect.gen(function* () {
		const { revision: _, ...incomplete } = arrangement;
		const error = yield* Effect.flip(readArrangement(incomplete));
		expect(String(error)).toContain("revision");
	}),
);
