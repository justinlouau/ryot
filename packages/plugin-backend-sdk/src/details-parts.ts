import type { JsonValue } from "@ryot-io/contract/schema/json";
import { Effect, Hash, Schema } from "@ryot-io/plugin-kit/effect";
import { jsonByteLength } from "@ryot-io/ts-utils/json";

import {
	PROVIDER_CONTINUATION_MAX_BYTES,
	type ProviderDetailsChildEntity,
	providerDetailsResultSchema,
} from "./provider";

export class ProviderChildrenChangedError extends Schema.TaggedError<
	ProviderChildrenChangedError,
	{ readonly brand: unique symbol }
>()("ProviderChildrenChangedError", { message: Schema.String }) {}

export class ProviderDetailsTooLargeError extends Schema.TaggedError<
	ProviderDetailsTooLargeError,
	{ readonly brand: unique symbol }
>()("ProviderDetailsTooLargeError", { message: Schema.String }) {}

/** `after` leads to the last child a part sent, from the root's own child down. */
const ChildContinuation = Schema.Struct({
	fingerprint: Schema.Finite,
	after: Schema.Array(Schema.String),
});
type ChildPath = (typeof ChildContinuation.Type)["after"];

const childIdentities = (children: readonly ProviderDetailsChildEntity[]): JsonValue =>
	children.map(({ externalId, childEntities, entitySchemaSlug }) => [
		externalId,
		entitySchemaSlug,
		childIdentities(childEntities ?? []),
	]);

/** Changes whenever a child is added, removed, moved or put in another place. */
const childrenFingerprint = (children: readonly ProviderDetailsChildEntity[]) =>
	Hash.string(JSON.stringify(childIdentities(children)));

/**
 * The children after `after` that fit `room`, each below the parents that lead to it. A parent comes
 * before its own children and is repeated in every part that holds more of them. `tooLarge` names a
 * child that does not fit a part of its own.
 */
const childPart = (
	children: readonly ProviderDetailsChildEntity[],
	after: ChildPath,
	room: number,
) => {
	const sent: { bytes: number; isFull: boolean; last?: ChildPath; tooLarge?: string } = {
		bytes: 0,
		isFull: false,
	};
	const take = (
		siblings: readonly ProviderDetailsChildEntity[],
		parents: ChildPath,
		[resumed, ...below]: ChildPath,
	) => {
		const taken: ProviderDetailsChildEntity[] = [];
		const start =
			resumed === undefined ? 0 : siblings.findIndex(({ externalId }) => externalId === resumed);
		for (const [index, { childEntities, ...child }] of siblings.slice(start).entries()) {
			const isSent = index === 0 && resumed !== undefined;
			const path = [...parents, child.externalId];
			const alone = childEntities ? { ...child, childEntities: [] } : child;
			const size = (jsonByteLength(alone) ?? 0) + 1;
			sent.bytes += size;
			if (!isSent) {
				if (sent.bytes > room) {
					sent.isFull = true;
					if (sent.last === undefined) {
						sent.tooLarge = child.externalId;
					}
					break;
				}
				sent.last = path;
			}
			const nested = childEntities && take(childEntities, path, isSent ? below : []);
			if (!isSent || nested?.length) {
				taken.push({ ...child, ...(nested ? { childEntities: nested } : {}) });
			} else {
				sent.bytes -= size;
			}
			if (sent.isFull) {
				break;
			}
		}
		return taken;
	};
	const childEntities = take(children, [], after);
	return { childEntities, tooLarge: sent.tooLarge, last: sent.isFull ? sent.last : undefined };
};

const decodeDetails = Schema.decodeUnknownEffect(providerDetailsResultSchema);

/**
 * What one execution returns of a provider's details: all of them, or a part of the child entities
 * when they do not fit `limitBytes`. `continuation` is the `childContinuation` of the part before.
 */
export const providerDetailsPart = Effect.fnUntraced(function* (
	value: unknown,
	continuation: unknown,
	limitBytes: number,
) {
	const details = yield* decodeDetails(value);
	const { childEntities = [], ...repeated } = details;
	if (continuation === undefined && childEntities.length === 0) {
		return details;
	}
	const fingerprint = childrenFingerprint(childEntities);
	const resumed =
		continuation === undefined
			? null
			: yield* Schema.decodeUnknownEffect(ChildContinuation)(continuation);
	if (resumed !== null && resumed.fingerprint !== fingerprint) {
		return yield* new ProviderChildrenChangedError({
			message: "The child entities changed since the last part of the details was read",
		});
	}
	const everyPart = { ...repeated, childEntities: [], childContinuation: "" };
	const room = limitBytes - PROVIDER_CONTINUATION_MAX_BYTES - (jsonByteLength(everyPart) ?? 0);
	const part = childPart(childEntities, resumed?.after ?? [], room);
	if (room < 0 || part.tooLarge !== undefined) {
		return yield* new ProviderDetailsTooLargeError({
			message:
				part.tooLarge === undefined
					? "The details do not fit a result, even without child entities"
					: `Child entity '${part.tooLarge}' does not fit a result beside what every part repeats`,
		});
	}
	return {
		...repeated,
		childEntities: part.childEntities,
		...(part.last === undefined ? {} : { childContinuation: { fingerprint, after: part.last } }),
	};
});
