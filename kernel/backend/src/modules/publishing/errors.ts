import { SharingError } from "@ryot-io/contract/modules/publishing/schemas";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Cause, Effect, Option } from "effect";

const reasons = {
	pro: kernelMessage("error.publishing.pro"),
	empty: kernelMessage("error.publishing.empty"),
	large: kernelMessage("error.publishing.large"),
	limit: kernelMessage("error.publishing.limit"),
	stale: kernelMessage("error.publishing.stale"),
	title: kernelMessage("error.publishing.title"),
	expiry: kernelMessage("error.publishing.expiry"),
	address: kernelMessage("error.publishing.address"),
	changed: kernelMessage("error.publishing.changed"),
	disabled: kernelMessage("error.publishing.disabled"),
	unavailable: kernelMessage("error.publishing.unavailable"),
} as const satisfies Record<SharingError["code"], unknown>;

export const sharingError = (code: SharingError["code"]) =>
	new SharingError({ code, reason: reasons[code] });
export const unavailable = () => sharingError("unavailable");

const asSharingError = (error: unknown) => {
	if (error instanceof SharingError) {
		return error;
	}
	return error instanceof EntitlementRequired ? sharingError("pro") : unavailable();
};

const isExpected = (cause: Cause.Cause<unknown>) =>
	Cause.hasInterruptsOnly(cause) ||
	Option.exists(
		Cause.findErrorOption(cause),
		(error) => error instanceof SharingError || error instanceof EntitlementRequired,
	);

/** Hides why a page could not be read from its reader, and logs it for the administrator. */
export const failAsSharingError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(
		Effect.tapCause((cause) =>
			isExpected(cause) ? Effect.void : Effect.logError("Shared page could not be read", cause),
		),
		Effect.mapError(asSharingError),
	);
