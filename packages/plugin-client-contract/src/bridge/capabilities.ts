import {
	ManagedAssetLocator,
	ManagedAssetResolutionBatch,
	TemporaryUploadToken,
} from "@ryot-io/contract/modules/assets/schemas";
import { SetCalendarSourceVisibilityBody } from "@ryot-io/contract/modules/calendar-sources/schemas";
import { CommitConflictCode, CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import {
	CollectionResponse,
	CreateCollectionBody,
	CreateMembershipBody,
	DeleteMembershipBody,
	MembershipResponse,
	ReorderMembershipBody,
	ReorderMembershipResponse,
} from "@ryot-io/contract/modules/collections/schemas";
import {
	EntityEditorSaveOutput,
	EntityEditorSaveRequest,
} from "@ryot-io/contract/modules/entities/editor";
import {
	RequestEntityEnrichmentBody,
	RequestEntityEnrichmentResult,
} from "@ryot-io/contract/modules/entities/schemas";
import { RatingScale } from "@ryot-io/contract/modules/events/rating-scale";
import {
	EntityUpdatedFrame,
	MAX_INTEREST_ENTITY_IDS,
} from "@ryot-io/contract/modules/live-updates/messages";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	DescribeResponse,
	PluginDescribeRequest,
	PluginExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { HttpUrl, IsoUtcString, strictStruct } from "@ryot-io/contract/schema/utils";
import { WeekDay } from "@ryot-io/i18n/locale";
import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { bridgeFields, bridgeRequest } from "./fields";
import { PluginFileSource } from "./files";

export const DEVICE_STORAGE_KEY_MAX_LENGTH = 128;
export const DEVICE_STORAGE_VALUE_MAX_BYTES = 65536;
export const DEVICE_STORAGE_PLUGIN_MAX_BYTES = 1048576;

export const PluginOperationPlainFailureReason = Schema.Literals([
	"transport",
	"operation-failed",
	"entitlement-required",
	"read-only-frame",
	"malformed-result",
]);

export const PluginOperationBridgeErrorReason = Schema.Literals([
	...PluginOperationPlainFailureReason.literals,
	"operation-rejected",
	"changes-conflict",
]);

export type PluginOperationBridgeErrorReason = Schema.Schema.Type<
	typeof PluginOperationBridgeErrorReason
>;

export const PluginAssetBridgeErrorReason = Schema.Literals([
	"transport",
	"asset-failed",
	"malformed-result",
]);

export type PluginAssetBridgeErrorReason = Schema.Schema.Type<typeof PluginAssetBridgeErrorReason>;

export const PluginUploadBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"operation-failed",
	"read-only-frame",
	"malformed-result",
]);

export type PluginUploadBridgeErrorReason = Schema.Schema.Type<
	typeof PluginUploadBridgeErrorReason
>;

/** Why a client capability failed, other than a rejection or a conflict, which carry their detail. */
export const RyotClientPlainErrorReason = Schema.Literals([
	...PluginOperationPlainFailureReason.literals,
	"link-open-failed",
	"activation-required",
	"disposed",
	"protocol",
	"asset-failed",
	"collection-failed",
	"collection-stale",
	"entity-save-failed",
	"query-failed",
	"invalid-input",
	"unsupported-capability",
	"invalid-request",
	"quota",
]);

export const RyotClientErrorReason = Schema.Literals([
	...RyotClientPlainErrorReason.literals,
	"operation-rejected",
	"changes-conflict",
]);

export type RyotClientErrorReason = Schema.Schema.Type<typeof RyotClientErrorReason>;

const capability = <Name extends string, Success extends Schema.Top, Reason extends Schema.Top>(
	name: Name,
	value: Success,
	reason: Reason,
) => {
	const success = strictStruct({ value, outcome: Schema.Literal("success") });
	const failure = strictStruct({ reason, outcome: Schema.Literal("failure") });
	const result = bridgeFields(`${name}-result`);
	return {
		request: bridgeRequest(`${name}-request`),
		outcome: Schema.Union([success, failure]),
		result: Schema.Union([
			strictStruct({ ...success.fields, ...result }),
			strictStruct({ ...failure.fields, ...result }),
		]),
	};
};

export const ExternalLinkRequest = strictStruct({ url: HttpUrl });

export type ExternalLinkRequest = Schema.Schema.Type<typeof ExternalLinkRequest>;

const externalLinkErrorReason = Schema.Literals([
	"invalid-request",
	"link-open-failed",
	"activation-required",
]);

export const ExternalLinkSuccess = strictStruct({ outcome: Schema.Literal("success") });

const externalLink = capability("external-link", ExternalLinkSuccess, externalLinkErrorReason);

export const PluginBridgeExternalLinkRequest = externalLink.request(ExternalLinkRequest.fields);

export const ExternalLinkOutcome = externalLink.outcome;

export type ExternalLinkOutcome = Schema.Schema.Type<typeof ExternalLinkOutcome>;

export const PluginBridgeExternalLinkResult = externalLink.result;

export const PluginCollectionBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"collection-failed",
	"collection-stale",
	"read-only-frame",
	"malformed-result",
]);

const collectionRequestVariants = [
	strictStruct({ input: CreateCollectionBody, action: Schema.Literal("create") }),
	strictStruct({ input: CreateMembershipBody, action: Schema.Literal("upsert-membership") }),
	strictStruct({ input: DeleteMembershipBody, action: Schema.Literal("remove-membership") }),
	strictStruct({ input: ReorderMembershipBody, action: Schema.Literal("reorder-membership") }),
] as const;

export const PluginCollectionRequest = Schema.Union(collectionRequestVariants);

export type PluginCollectionRequest = Schema.Schema.Type<typeof PluginCollectionRequest>;

const collection = capability(
	"collection",
	Schema.Union([CollectionResponse, MembershipResponse, ReorderMembershipResponse]),
	PluginCollectionBridgeErrorReason,
);

export const PluginBridgeCollectionRequest = Schema.Union(
	collectionRequestVariants.map((variant) => collection.request(variant.fields)),
);

export const PluginCollectionOutcome = collection.outcome;

export type PluginCollectionOutcome = Schema.Schema.Type<typeof PluginCollectionOutcome>;

export const PluginBridgeCollectionResult = collection.result;

export const PluginCalendarSourceVisibilityBridgeErrorReason = Schema.Literals([
	"transport",
	"invalid-request",
	"malformed-result",
]);

export const PluginCalendarSourceVisibilityRequest = SetCalendarSourceVisibilityBody;

export type PluginCalendarSourceVisibilityRequest = Schema.Schema.Type<
	typeof PluginCalendarSourceVisibilityRequest
>;

const calendarSourceVisibility = capability(
	"calendar-source-visibility",
	Schema.Null,
	PluginCalendarSourceVisibilityBridgeErrorReason,
);

export const PluginBridgeCalendarSourceVisibilityRequest = calendarSourceVisibility.request(
	PluginCalendarSourceVisibilityRequest.fields,
);

export const PluginCalendarSourceVisibilityOutcome = calendarSourceVisibility.outcome;

export type PluginCalendarSourceVisibilityOutcome = Schema.Schema.Type<
	typeof PluginCalendarSourceVisibilityOutcome
>;

export const PluginBridgeCalendarSourceVisibilityResult = calendarSourceVisibility.result;

export const PluginManagedAssetResolution = strictStruct({
	url: HttpUrl,
	expiresAt: IsoUtcString,
	asset: ManagedAssetLocator,
});

export type PluginManagedAssetResolution = Schema.Schema.Type<typeof PluginManagedAssetResolution>;

export const PluginAssetRequest = strictStruct({ assets: ManagedAssetResolutionBatch });

export type PluginAssetRequest = Schema.Schema.Type<typeof PluginAssetRequest>;

const asset = capability(
	"asset",
	Schema.Array(PluginManagedAssetResolution),
	PluginAssetBridgeErrorReason,
);

export const PluginBridgeAssetRequest = asset.request(PluginAssetRequest.fields);

export const PluginBridgeAssetCancel = strictStruct(bridgeFields("asset-cancel"));

export const PluginAssetOutcome = asset.outcome;

export type PluginAssetOutcome = Schema.Schema.Type<typeof PluginAssetOutcome>;

export const PluginBridgeAssetResult = asset.result;

export const PluginOperationRequest = strictStruct({
	input: JsonValue,
	packageId: PluginPackageId,
	operationSlug: Schema.String,
	submittedAt: Schema.optional(Schema.String),
	idempotencyKey: Schema.optional(Schema.NonEmptyString),
});

export type PluginOperationRequest = Schema.Schema.Type<typeof PluginOperationRequest>;

export const PluginBridgeOperationRequest = strictStruct({
	...PluginOperationRequest.fields,
	...bridgeFields("operation-request"),
});

const pluginOperationSuccessFields = {
	outcome: Schema.Literal("success"),
	value: strictStruct({ value: JsonValue, committed: CommittedChanges }),
};

/**
 * The ways an operation fails, each with `fields`: a `plain` reason, a rejection with its message, or
 * a commit conflict with its code.
 */
export const pluginOperationFailures = <
	const Fields extends Schema.Struct.Fields,
	Plain extends Schema.Top,
>(
	fields: Fields,
	plain: Plain,
) =>
	[
		strictStruct({ ...fields, reason: plain }),
		strictStruct({
			...fields,
			conflict: CommitConflictCode,
			reason: Schema.Literal("changes-conflict"),
		}),
		strictStruct({ ...fields, message: Message, reason: Schema.Literal("operation-rejected") }),
	] as const;

const pluginOperationFailureFields = { outcome: Schema.Literal("failure") };

const pluginBridgeOperationResultFields = bridgeFields("operation-result");

export const PluginOperationOutcome = Schema.Union([
	strictStruct(pluginOperationSuccessFields),
	...pluginOperationFailures(pluginOperationFailureFields, PluginOperationPlainFailureReason),
]);

export type PluginOperationOutcome = Schema.Schema.Type<typeof PluginOperationOutcome>;

export const PluginBridgeOperationResult = Schema.Union([
	strictStruct({ ...pluginOperationSuccessFields, ...pluginBridgeOperationResultFields }),
	...pluginOperationFailures(
		{ ...pluginOperationFailureFields, ...pluginBridgeOperationResultFields },
		PluginOperationPlainFailureReason,
	),
]);

export const PluginEntitySaveBridgeErrorReason = Schema.Literals([
	"transport",
	"invalid-request",
	"entity-save-failed",
	"read-only-frame",
	"malformed-result",
]);

export type PluginEntitySaveBridgeErrorReason = Schema.Schema.Type<
	typeof PluginEntitySaveBridgeErrorReason
>;

const entitySave = capability(
	"entity-editor-save",
	EntityEditorSaveOutput,
	PluginEntitySaveBridgeErrorReason,
);

export const PluginBridgeEntitySaveRequest = entitySave.request(EntityEditorSaveRequest.fields);

export const PluginEntitySaveOutcome = entitySave.outcome;

export type PluginEntitySaveOutcome = Schema.Schema.Type<typeof PluginEntitySaveOutcome>;

export const PluginBridgeEntitySaveResult = entitySave.result;

export const PluginEnrichmentBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
	"read-only-frame",
]);

export type PluginEnrichmentBridgeErrorReason = Schema.Schema.Type<
	typeof PluginEnrichmentBridgeErrorReason
>;

export const PluginEnrichmentRequest = strictStruct({
	...RequestEntityEnrichmentBody.fields,
	entityId: EntityId,
});

export type PluginEnrichmentRequest = Schema.Schema.Type<typeof PluginEnrichmentRequest>;

const enrichment = capability(
	"enrichment",
	RequestEntityEnrichmentResult,
	PluginEnrichmentBridgeErrorReason,
);

export const PluginBridgeEnrichmentRequest = enrichment.request(PluginEnrichmentRequest.fields);

export const PluginEnrichmentOutcome = enrichment.outcome;

export type PluginEnrichmentOutcome = Schema.Schema.Type<typeof PluginEnrichmentOutcome>;

export const PluginBridgeEnrichmentResult = enrichment.result;

export const DeviceStorageBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"quota",
	"transport",
]);

const deviceStorageRequestFields = {
	pluginId: PluginId,
	key: Schema.String.pipe(
		Schema.check(Schema.isMinLength(1), Schema.isMaxLength(DEVICE_STORAGE_KEY_MAX_LENGTH)),
	),
};

const deviceStorageRequestVariants = [
	strictStruct({ ...deviceStorageRequestFields, action: Schema.Literal("get") }),
	strictStruct({ ...deviceStorageRequestFields, value: JsonValue, action: Schema.Literal("set") }),
	strictStruct({ ...deviceStorageRequestFields, action: Schema.Literal("remove") }),
] as const;

export const DeviceStorageRequest = Schema.Union(deviceStorageRequestVariants);

export type DeviceStorageRequest = Schema.Schema.Type<typeof DeviceStorageRequest>;

const deviceStorage = capability(
	"device-storage",
	Schema.NullOr(JsonValue),
	DeviceStorageBridgeErrorReason,
);

export const PluginBridgeDeviceStorageRequest = Schema.Union(
	deviceStorageRequestVariants.map((variant) => deviceStorage.request(variant.fields)),
);

export const DeviceStorageOutcome = deviceStorage.outcome;

export type DeviceStorageOutcome = Schema.Schema.Type<typeof DeviceStorageOutcome>;

export const PluginBridgeDeviceStorageResult = deviceStorage.result;

export const PluginUserSettingsBridgeErrorReason = Schema.Literals([
	"invalid-request",
	"transport",
]);

export const PluginUserSettingsRequest = strictStruct({ pluginId: PluginId });

export type PluginUserSettingsRequest = Schema.Schema.Type<typeof PluginUserSettingsRequest>;

const userSettings = capability(
	"user-settings",
	Schema.Record(Schema.String, JsonValue),
	PluginUserSettingsBridgeErrorReason,
);

export const PluginBridgeUserSettingsRequest = userSettings.request(
	PluginUserSettingsRequest.fields,
);

export const PluginUserSettingsOutcome = userSettings.outcome;

export type PluginUserSettingsOutcome = Schema.Schema.Type<typeof PluginUserSettingsOutcome>;

export const PluginBridgeUserSettingsResult = userSettings.result;

export const PluginUserPreferences = strictStruct({
	timeZone: TimeZone,
	weekStart: WeekDay,
	ratingScale: RatingScale,
});

export type PluginUserPreferences = Schema.Schema.Type<typeof PluginUserPreferences>;

export const PluginAccount = strictStruct({
	entitlements: Entitlements,
	preferences: PluginUserPreferences,
});

export type PluginAccount = Schema.Schema.Type<typeof PluginAccount>;

export const PluginAccountBridgeErrorReason = Schema.Literals(["invalid-request", "transport"]);

const account = capability("account", PluginAccount, PluginAccountBridgeErrorReason);

export const PluginBridgeAccountRequest = account.request({});

export const PluginAccountOutcome = account.outcome;

export type PluginAccountOutcome = Schema.Schema.Type<typeof PluginAccountOutcome>;

export const PluginBridgeAccountResult = account.result;

const pluginUploadFileFields = {
	fileName: Schema.String,
	source: PluginFileSource,
	contentType: Schema.String,
};

const pluginUploadRequestVariants = [
	strictStruct({ ...pluginUploadFileFields, action: Schema.Literal("temporary") }),
	strictStruct({ ...pluginUploadFileFields, action: Schema.Literal("permanent") }),
] as const;

export const PluginUploadRequest = Schema.Union(pluginUploadRequestVariants);

export type PluginUploadRequest = Schema.Schema.Type<typeof PluginUploadRequest>;

export const PluginBridgeUploadRequest = Schema.Union(
	pluginUploadRequestVariants.map((variant) =>
		strictStruct({ ...variant.fields, ...bridgeFields("upload-request") }),
	),
);

const pluginUploadResultVariants = [
	strictStruct({ token: TemporaryUploadToken, action: Schema.Literal("temporary") }),
	strictStruct({ asset: ManagedAssetLocator, action: Schema.Literal("permanent") }),
] as const;

export const PluginUploadResult = Schema.Union(pluginUploadResultVariants);

export type PluginUploadResult = Schema.Schema.Type<typeof PluginUploadResult>;

const upload = capability("upload", PluginUploadResult, PluginUploadBridgeErrorReason);
export const PluginUploadOutcome = upload.outcome;
export type PluginUploadOutcome = Schema.Schema.Type<typeof PluginUploadOutcome>;
export const PluginBridgeUploadResult = upload.result;

export const PluginRyotQLFailureReason = Schema.Literals([
	"query-failed",
	"transport",
	"entitlement-required",
]);

const ryotQL = capability(
	"ryotql",
	Schema.Union([RyotQLResponse, DescribeResponse]),
	PluginRyotQLFailureReason,
);

export const PluginBridgeRyotQLRequest = Schema.Union([
	ryotQL.request({ request: PluginExecutionRequest, action: Schema.Literal("execute") }),
	ryotQL.request({ request: PluginDescribeRequest, action: Schema.Literal("describe") }),
]);

export type PluginBridgeRyotQLRequest = Schema.Schema.Type<typeof PluginBridgeRyotQLRequest>;

export type PluginRyotQLRequest =
	| { readonly action: "execute"; readonly request: PluginExecutionRequest }
	| { readonly action: "describe"; readonly request: PluginDescribeRequest };

export const PluginBridgeRyotQLCancel = strictStruct(bridgeFields("ryotql-cancel"));

export const PluginRyotQLOutcome = ryotQL.outcome;

export type PluginRyotQLOutcome = Schema.Schema.Type<typeof PluginRyotQLOutcome>;

export const PluginBridgeRyotQLResult = ryotQL.result;

export const EntityWatch = strictStruct({
	visible: Schema.Array(EntityId),
	foreground: Schema.Array(EntityId),
	/** Foreground entities whose full provider image set the page shows. */
	assets: Schema.optional(Schema.Array(EntityId)),
});

export type EntityWatch = Schema.Codec.Encoded<typeof EntityWatch>;

/** The watched entities by the most a page needs of each, highest need first. */
export const entityWatchLevels = (interest: EntityWatch) => {
	const assets = new Set(interest.assets);
	const foreground = new Set(interest.foreground.filter((id) => !assets.has(id)));
	const visible = interest.visible.filter((id) => !assets.has(id) && !foreground.has(id));
	return {
		assets: [...assets].sort(),
		foreground: [...foreground].sort(),
		visible: [...new Set(visible)].sort(),
	};
};

export const watchesEntity = (interest: EntityWatch, entityId: string) =>
	interest.foreground.includes(entityId) ||
	interest.visible.includes(entityId) ||
	interest.assets?.includes(entityId) === true;

export const PluginBridgeEntityWatch = strictStruct({
	...EntityWatch.fields,
	type: Schema.Literal("entity-watches"),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ visible, foreground, assets = [] }) =>
				assets.length + foreground.length + visible.length <= MAX_INTEREST_ENTITY_IDS ||
				"Too many entity interests",
		),
	),
);

export const PluginBridgeEntityUpdated = strictStruct(EntityUpdatedFrame.fields);
