import type { JsonValue } from "@ryot-io/contract/schema/json";
import type {
	ProviderDetailsChildEntity,
	ProviderDetailsResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "effect";

import { consumeProviderInventory } from "./inventory";

/** All parts are held in memory at once, so this bounds what one entity may take. */
const CHILD_PARTS_MAX = 20;

type ChildrenPart = Pick<ProviderDetailsResult, "childEntities" | "childContinuation">;

/** Joins the parts of a child list. A parent whose children span parts is repeated in each of them. */
const joinChildren = (
	children: readonly ProviderDetailsChildEntity[],
	more: readonly ProviderDetailsChildEntity[],
): readonly ProviderDetailsChildEntity[] => {
	const last = children.at(-1);
	const [first, ...rest] = more;
	return last === undefined || first === undefined || last.externalId !== first.externalId
		? [...children, ...more]
		: [
				...children.slice(0, -1),
				{
					...last,
					childEntities: joinChildren(last.childEntities ?? [], first.childEntities ?? []),
				},
				...rest,
			];
};

/** Reads every part of an entity's children before any is saved, so none is taken for removed. */
export const readChildEntities = Effect.fn("readProviderChildEntities")(function* <E, R>(
	name: string,
	first: ChildrenPart,
	nextPart: (continuation: JsonValue, index: number) => Effect.Effect<ChildrenPart, E, R>,
) {
	const page = ({ childContinuation, childEntities = [] }: ChildrenPart) => ({
		childEntities,
		coverage:
			childContinuation === undefined
				? { status: "complete" as const }
				: { status: "more" as const, continuation: childContinuation },
	});
	let children: readonly ProviderDetailsChildEntity[] = [];
	yield* consumeProviderInventory({
		name,
		maxPages: CHILD_PARTS_MAX,
		pageLabel: "Child entity parts",
		firstPage: Effect.succeed(page(first)),
		nextPage: (continuation, index) => Effect.map(nextPart(continuation, index), page),
		write: (part) =>
			Effect.sync(() => {
				children = joinChildren(children, part.childEntities);
				return true;
			}),
	});
	return children;
});
