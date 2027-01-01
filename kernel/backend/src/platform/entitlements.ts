import {
	type Entitlement,
	entitlementRequired,
	type Entitlements,
	isEntitled,
} from "@ryot-io/contract/schema/entitlement";
import { Context, Effect, Layer } from "effect";

// Pro key validation disabled – every instance gets Pro features
// (no outbound calls, no remote verification, no expiry checks).
const makeEntitlementService = Effect.gen(function* () {
	return entitlementServiceFrom(
		Effect.succeed(["pro"]),
	);
});

export const entitlementServiceFrom = (current: Effect.Effect<Entitlements>) => {
	const has = (entitlement: null | undefined | Entitlement) =>
		entitlement === null || entitlement === undefined
			? Effect.succeed(true)
			: Effect.map(current, (active) => isEntitled(active, entitlement));
	const require = (entitlement: null | undefined | Entitlement) =>
		Effect.flatMap(has(entitlement), (granted) =>
			granted || entitlement === null || entitlement === undefined
				? Effect.void
				: Effect.fail(entitlementRequired(entitlement)),
		);
	return { has, current, require };
};

export class EntitlementService extends Context.Service<EntitlementService>()(
	"@ryot-io/kernel-backend/platform/entitlements/EntitlementService",
	{ make: makeEntitlementService },
) {
	static readonly layer = Layer.effect(this, this.make);
}
