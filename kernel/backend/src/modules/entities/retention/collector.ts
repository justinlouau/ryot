import { EntityId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { DatabaseSession } from "#platform/db/session";

import { type DueEntity, makeEntityRetentionRepository } from "./repository";

/** Rows one batch may read to decide whether neighbors are kept, as a multiple of its size. */
const NEIGHBOR_READS = 10;

export const makeEntityGraphCollector = (
	overrides?: Partial<Effect.Success<typeof makeEntityRetentionRepository>>,
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const repository = { ...(yield* makeEntityRetentionRepository), ...overrides };
		const requests = yield* EnrichmentRequests;

		type Catalog = Effect.Success<ReturnType<typeof repository.loadCatalog>>;

		/**
		 * Locks whole units until the batch is full. A lock stops new relationships to its entity, so only
		 * what is read under it is certain: a unit that another writer holds or changed is left for later.
		 */
		const lockUnits = Effect.fnUntraced(function* (
			catalog: Catalog,
			seeds: ReadonlyArray<DueEntity>,
			limit: number,
		) {
			const composed = yield* repository.composedIds(
				catalog,
				seeds.map(({ id }) => id),
			);
			const singles = seeds.flatMap(({ id }) => (composed.has(id) ? [] : [id]));
			const lockedSingles = [...(yield* repository.lockMembers(singles))];
			const joined = yield* repository.composedIds(catalog, lockedSingles);
			const units = lockedSingles.flatMap((id) => (joined.has(id) ? [] : [[id]]));
			const seen = new Set<string>();
			let size = units.length;
			let last: null | DueEntity = null;
			for (const seed of seeds) {
				if (composed.has(seed.id) && !seen.has(seed.id)) {
					if (size >= limit) {
						break;
					}
					const members = yield* repository.compositionUnit(catalog, seed.id);
					for (const id of members) {
						seen.add(id);
					}
					const locked = yield* repository.lockMembers(members);
					const current = new Set(yield* repository.compositionUnit(catalog, seed.id));
					if (locked.size === members.length && locked.symmetricDifference(current).size === 0) {
						units.push(members);
						size += members.length;
					}
				}
				last = seed;
			}
			return { last, units };
		});

		/** Which neighbors are kept in their own right; those past the batch's reads are undecided. */
		const judgeNeighbors = Effect.fnUntraced(function* (
			catalog: Catalog,
			neighbors: ReadonlyArray<string>,
			limit: number,
		) {
			const kept = new Set<string>();
			const undecided = new Set<string>();
			const alone = neighbors.map((id) => [id]);
			const liveAlone = yield* repository.liveUnits(catalog, alone);
			const rest: string[] = [];
			for (const unit of alone) {
				for (const id of unit) {
					if (liveAlone.has(unit)) {
						kept.add(id);
					} else {
						rest.push(id);
					}
				}
			}
			const composed = yield* repository.composedIds(catalog, rest);
			const units = new Map<string, ReadonlyArray<string>>();
			let reads = 0;
			for (const id of rest) {
				if (!composed.has(id)) {
					continue;
				}
				if (reads >= limit) {
					undecided.add(id);
					continue;
				}
				const members = yield* repository.compositionUnit(catalog, id);
				reads += members.length;
				units.set(id, members);
			}
			const live = yield* repository.liveUnits(catalog, [...units.values()]);
			for (const [id, members] of units) {
				if (live.has(members)) {
					kept.add(id);
				}
			}
			return { kept, undecided };
		});

		/**
		 * Examines the due units after the cursor and returns where the next batch continues. Units left
		 * undecided or held by another writer stay due for a later tick, so they never block the rest.
		 */
		const runBatch = Effect.fn("EntityGraphCollector.runBatch")(function* (input: {
			readonly limit: number;
			readonly after: null | DueEntity;
		}) {
			return yield* session.transaction(
				Effect.gen(function* () {
					const idle = { next: null, deferred: 0, collected: 0 };
					if (yield* repository.hasActiveBackup()) {
						return idle;
					}
					const seeds = yield* repository.listDue(input);
					if (seeds.length === 0) {
						return idle;
					}
					const catalog = yield* repository.loadCatalog();
					const { last, units } = yield* lockUnits(catalog, seeds, input.limit);
					const live = yield* repository.liveUnits(catalog, units);
					const unreferenced = units.filter((members) => !live.has(members));

					const deadMembers = new Set(unreferenced.flat());
					const edges = yield* repository.referenceNeighbors(catalog, [...deadMembers]);
					const neighborsOf = new Map<string, string[]>();
					for (const { memberId, neighborId } of edges) {
						if (deadMembers.has(neighborId)) {
							continue;
						}
						const neighbors = neighborsOf.get(memberId);
						if (neighbors) {
							neighbors.push(neighborId);
						} else {
							neighborsOf.set(memberId, [neighborId]);
						}
					}
					const { kept, undecided } = yield* judgeNeighbors(
						catalog,
						[...new Set([...neighborsOf.values()].flat())],
						input.limit * NEIGHBOR_READS,
					);

					const deferred = units.filter((members) => live.has(members));
					const collected: string[] = [];
					for (const members of unreferenced) {
						const neighbors = members.flatMap((id) => neighborsOf.get(id) ?? []);
						if (neighbors.some((id) => kept.has(id))) {
							deferred.push(members);
						} else if (!neighbors.some((id) => undecided.has(id))) {
							collected.push(...members);
						}
					}
					const collectedIds = new Set(collected);
					yield* repository.defer(deferred);
					yield* requests.cancelForEntities(collected.map((id) => EntityId.make(id)));
					const count = yield* repository.collect({
						ids: collected,
						survivingNeighbors: [
							...new Set(
								edges.flatMap(({ memberId, neighborId }) =>
									collectedIds.has(memberId) && !collectedIds.has(neighborId) ? [neighborId] : [],
								),
							),
						],
					});
					return { next: last, collected: count, deferred: deferred.flat().length };
				}),
			);
		});

		return { runBatch };
	});
