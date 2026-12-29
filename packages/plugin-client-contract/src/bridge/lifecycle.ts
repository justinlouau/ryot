import { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import { ShareTarget } from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { NamespaceCatalog } from "@ryot-io/i18n/catalog";
import { LocaleTag, TextDirection } from "@ryot-io/i18n/locale";
import { Message, MessageNamespace } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { ClientCompositionMetadata, clientVersionFields } from "../artifact";
import {
	ClientPageContext,
	KernelShortcut,
	MAX_PAGE_SHORTCUTS,
	PluginLeadingIntent,
	PluginLogicalLocation,
	PluginNavigationTarget,
} from "../navigation";
import { RyotClientPlainErrorReason } from "./capabilities";
import { bridgeFields, bridgeRequest } from "./fields";
import { PluginFileSource } from "./files";

export const CLIENT_BRIDGE_MAX_PENDING_REQUESTS = 64;
export const CLIENT_BRIDGE_BOOTSTRAP = "ryot-client-bootstrap";
export const CLIENT_BRIDGE_NONCE_ELEMENT_ID = "ryot-client-bridge-nonce";

export const PluginBridgeBootstrapProof = strictStruct({
	nonce: Schema.String,
	composition: ClientCompositionMetadata,
});

export type PluginBridgeBootstrapProof = typeof PluginBridgeBootstrapProof.Type;

export const CLIENT_PAGE_ROOT_ELEMENT_ID = "app";
export const CLIENT_COMPOSITION_DESCRIPTOR_ELEMENT_ID = "ryot-client-composition";
export const CLIENT_COMPOSITION_METADATA_ELEMENT_ID = "ryot-client-composition-metadata";

export const PluginThemeMode = Schema.Literals(["light", "dark"]);

export const PluginThemeSnapshot = strictStruct({ resolvedMode: PluginThemeMode });

export type PluginThemeSnapshot = Schema.Schema.Type<typeof PluginThemeSnapshot>;

const pluginBridgeIdentityFields = {
	sessionId: Schema.String,
	compositionHash: Schema.String,
	...clientVersionFields,
};

const pluginSafeAreaInset = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const PluginBridgeCatalog = strictStruct({ ...NamespaceCatalog.fields, locale: LocaleTag });

export type PluginBridgeCatalog = Schema.Schema.Type<typeof PluginBridgeCatalog>;

/**
 * The host's catalogs for the locale's fallback chain: the kernel's and every listed plugin's.
 * `pendingNamespaces` lists the namespaces whose catalogs are still loading.
 */
const pluginBridgeLocaleFields = {
	locale: LocaleTag,
	dir: TextDirection,
	catalogs: Schema.Array(PluginBridgeCatalog),
	pendingNamespaces: Schema.Array(MessageNamespace),
};

export const PluginBridgeInit = strictStruct({
	...pluginBridgeIdentityFields,
	...pluginBridgeLocaleFields,
	mode: PluginThemeMode,
	inline: Schema.Boolean,
	documentKey: Schema.String,
	safeAreaTop: pluginSafeAreaInset,
	safeAreaBottom: pluginSafeAreaInset,
	page: Schema.optional(ClientPageContext),
});

export type PluginBridgeInit = Schema.Schema.Type<typeof PluginBridgeInit>;

export const PluginBridgeReady = strictStruct(pluginBridgeIdentityFields);

export type PluginBridgeReady = Schema.Schema.Type<typeof PluginBridgeReady>;

export const PluginBridgeLocation = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	compact: Schema.Boolean,
	edgeBack: Schema.Boolean,
	leading: PluginLeadingIntent,
	location: PluginLogicalLocation,
	type: Schema.Literal("location"),
});

export type PluginBridgeLocation = Schema.Schema.Type<typeof PluginBridgeLocation>;

export const PluginBridgeDocument = strictStruct({
	documentKey: Schema.String,
	type: Schema.Literal("document"),
	navigation: PluginBridgeLocation,
	page: Schema.optional(ClientPageContext),
});

export type PluginBridgeDocument = Schema.Schema.Type<typeof PluginBridgeDocument>;

export const PluginBridgeNavigateBack = strictStruct({ type: Schema.Literal("navigate-back") });

export type PluginBridgeNavigateBack = Schema.Schema.Type<typeof PluginBridgeNavigateBack>;

export const PluginBridgeOverlayState = strictStruct({
	type: Schema.Literal("overlay-state"),
	/** Every open overlay, each of which one Back closes. */
	count: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
	/** How many of them cover the screen, unlike a menu. */
	covering: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type PluginBridgeOverlayState = Schema.Schema.Type<typeof PluginBridgeOverlayState>;

/** The active screen's content height in CSS pixels, which an auto-height host sizes its frame to. */
export const PluginBridgeContentHeight = strictStruct({
	type: Schema.Literal("content-height"),
	height: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type PluginBridgeContentHeight = Schema.Schema.Type<typeof PluginBridgeContentHeight>;

export const PluginBridgeDismissOverlay = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("dismiss-overlay"),
});

export type PluginBridgeDismissOverlay = Schema.Schema.Type<typeof PluginBridgeDismissOverlay>;

export const PluginBridgeDismissOverlayResult = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("dismiss-overlay-result"),
});

export type PluginBridgeDismissOverlayResult = Schema.Schema.Type<
	typeof PluginBridgeDismissOverlayResult
>;

export const PluginBridgeCapture = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("capture"),
});

export type PluginBridgeCapture = Schema.Schema.Type<typeof PluginBridgeCapture>;

const captureResultFields = { requestId: Schema.String, type: Schema.Literal("capture-result") };

export const PluginBridgeCaptureResult = Schema.Union([
	strictStruct({
		...captureResultFields,
		value: PluginFileSource,
		outcome: Schema.Literal("success"),
	}),
	strictStruct({ ...captureResultFields, reason: Message, outcome: Schema.Literal("failure") }),
]);

export type PluginBridgeCaptureResult = Schema.Schema.Type<typeof PluginBridgeCaptureResult>;

export const PluginBridgeOpenDrawer = strictStruct({ type: Schema.Literal("open-drawer") });

export type PluginBridgeOpenDrawer = Schema.Schema.Type<typeof PluginBridgeOpenDrawer>;

export const PluginBridgeKernelShortcut = strictStruct({
	shortcut: KernelShortcut,
	type: Schema.Literal("kernel-shortcut"),
});

export type PluginBridgeKernelShortcut = Schema.Schema.Type<typeof PluginBridgeKernelShortcut>;

export const PluginBridgePageShortcuts = strictStruct({
	type: Schema.Literal("page-shortcuts"),
	shortcuts: Schema.Array(Schema.String).pipe(Schema.check(Schema.isMaxLength(MAX_PAGE_SHORTCUTS))),
});

export type PluginBridgePageShortcuts = Schema.Schema.Type<typeof PluginBridgePageShortcuts>;

export const PluginBridgePageShortcutPress = strictStruct({
	shortcut: Schema.String,
	type: Schema.Literal("page-shortcut-press"),
});

export type PluginBridgePageShortcutPress = Schema.Schema.Type<
	typeof PluginBridgePageShortcutPress
>;

export const PluginBridgeNavigate = strictStruct({
	target: PluginNavigationTarget,
	type: Schema.Literal("navigate"),
	mode: Schema.Literals(["push", "replace"]),
});

export type PluginBridgeNavigate = Schema.Schema.Type<typeof PluginBridgeNavigate>;

export const PluginPageSearchUpdate = Schema.Record(Schema.String, Schema.NullOr(Schema.String));

export type PluginPageSearchUpdate = Schema.Schema.Type<typeof PluginPageSearchUpdate>;

export const PluginBridgePageSearch = strictStruct({
	update: PluginPageSearchUpdate,
	type: Schema.Literal("page-search"),
	mode: Schema.Literals(["push", "replace"]),
});

export type PluginBridgePageSearch = Schema.Schema.Type<typeof PluginBridgePageSearch>;

const hostScreen = <Name extends `${string}-screen`, Outcome extends Schema.Top>(
	name: Name,
	value: Outcome,
) => {
	const fields = bridgeFields(`${name}-result`);
	return {
		request: bridgeRequest(name),
		cancel: strictStruct(bridgeFields(`${name}-cancel`)),
		result: Schema.Union([
			strictStruct({ ...fields, value, outcome: Schema.Literal("success") }),
			strictStruct({
				...fields,
				reason: RyotClientPlainErrorReason,
				outcome: Schema.Literal("failure"),
			}),
		]),
	};
};

export const PickEntityRequest = strictStruct({
	schema: EntitySchemaReference,
	initialQuery: Schema.optional(Schema.String),
	library: Schema.optional(ProviderLibraryMembership),
	/** Chooses only among the person's own items of the schema, under this title. */
	own: Schema.optional(strictStruct({ title: Message, excluding: Schema.Array(EntityId) })),
});

export type PickEntityRequest = Schema.Schema.Type<typeof PickEntityRequest>;

export const PickEntityOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("selected"), entityIds: Schema.Array(EntityId) }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
	strictStruct({ kind: Schema.Literal("create-requested") }),
]);

export type PickEntityOutcome = Schema.Schema.Type<typeof PickEntityOutcome>;

const pickEntityScreen = hostScreen("pick-entity-screen", PickEntityOutcome);

export const PluginBridgePickEntityScreen = pickEntityScreen.request(PickEntityRequest.fields);

export const PluginBridgePickEntityScreenCancel = pickEntityScreen.cancel;

export const PluginBridgePickEntityScreenResult = pickEntityScreen.result;

export const EditCollectionRequest = strictStruct({ collectionId: Schema.optional(EntityId) });

export type EditCollectionRequest = Schema.Schema.Type<typeof EditCollectionRequest>;

export const EditCollectionOutcome = Schema.Union([
	strictStruct({ collectionId: EntityId, kind: Schema.Literal("saved") }),
	strictStruct({ kind: Schema.Literal("deleted") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type EditCollectionOutcome = Schema.Schema.Type<typeof EditCollectionOutcome>;

const editCollectionScreen = hostScreen("edit-collection-screen", EditCollectionOutcome);

export const PluginBridgeEditCollectionScreen = editCollectionScreen.request(
	EditCollectionRequest.fields,
);

export const PluginBridgeEditCollectionScreenCancel = editCollectionScreen.cancel;

export const PluginBridgeEditCollectionScreenResult = editCollectionScreen.result;

export const AddToCollectionRequest = strictStruct({
	entityId: EntityId,
	collectionId: Schema.optional(EntityId),
});

export type AddToCollectionRequest = Schema.Schema.Type<typeof AddToCollectionRequest>;

export const AddToCollectionOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("saved") }),
	strictStruct({ kind: Schema.Literal("removed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type AddToCollectionOutcome = Schema.Schema.Type<typeof AddToCollectionOutcome>;

const addToCollectionScreen = hostScreen("add-to-collection-screen", AddToCollectionOutcome);

export const PluginBridgeAddToCollectionScreen = addToCollectionScreen.request(
	AddToCollectionRequest.fields,
);

export const PluginBridgeAddToCollectionScreenCancel = addToCollectionScreen.cancel;

export const PluginBridgeAddToCollectionScreenResult = addToCollectionScreen.result;

export const ManageRemindersRequest = strictStruct({
	entityId: EntityId,
	parentEntityId: Schema.optional(EntityId),
});

export type ManageRemindersRequest = Schema.Schema.Type<typeof ManageRemindersRequest>;

export const ManageRemindersOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ManageRemindersOutcome = Schema.Schema.Type<typeof ManageRemindersOutcome>;

const manageRemindersScreen = hostScreen("manage-reminders-screen", ManageRemindersOutcome);

export const PluginBridgeManageRemindersScreen = manageRemindersScreen.request(
	ManageRemindersRequest.fields,
);

export const PluginBridgeManageRemindersScreenCancel = manageRemindersScreen.cancel;

export const PluginBridgeManageRemindersScreenResult = manageRemindersScreen.result;

export const ReportEntityRequest = strictStruct({ entityId: EntityId });

export type ReportEntityRequest = Schema.Schema.Type<typeof ReportEntityRequest>;

export const ReportEntityOutcome = Schema.Union([
	strictStruct({ hidden: Schema.Boolean, kind: Schema.Literal("submitted") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ReportEntityOutcome = Schema.Schema.Type<typeof ReportEntityOutcome>;

const reportEntityScreen = hostScreen("report-entity-screen", ReportEntityOutcome);

export const PluginBridgeReportEntityScreen = reportEntityScreen.request(
	ReportEntityRequest.fields,
);

export const PluginBridgeReportEntityScreenCancel = reportEntityScreen.cancel;

export const PluginBridgeReportEntityScreenResult = reportEntityScreen.result;

export const ShareRequest = strictStruct({ target: ShareTarget });

export type ShareRequest = Schema.Schema.Type<typeof ShareRequest>;

export const ShareOutcome = strictStruct({ kind: Schema.Literals(["shared", "cancelled"]) });

export type ShareOutcome = Schema.Schema.Type<typeof ShareOutcome>;

const shareScreen = hostScreen("share-screen", ShareOutcome);

export const PluginBridgeShareScreen = shareScreen.request(ShareRequest.fields);

export const PluginBridgeShareScreenCancel = shareScreen.cancel;

export const PluginBridgeShareScreenResult = shareScreen.result;

export const ManageCollectionReviewsRequest = strictStruct({ collectionId: EntityId });

export type ManageCollectionReviewsRequest = Schema.Schema.Type<
	typeof ManageCollectionReviewsRequest
>;

export const ManageCollectionReviewsOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ManageCollectionReviewsOutcome = Schema.Schema.Type<
	typeof ManageCollectionReviewsOutcome
>;

const manageCollectionReviewsScreen = hostScreen(
	"manage-collection-reviews-screen",
	ManageCollectionReviewsOutcome,
);

export const PluginBridgeManageCollectionReviewsScreen = manageCollectionReviewsScreen.request(
	ManageCollectionReviewsRequest.fields,
);

export const PluginBridgeManageCollectionReviewsScreenCancel = manageCollectionReviewsScreen.cancel;

export const PluginBridgeManageCollectionReviewsScreenResult = manageCollectionReviewsScreen.result;

const AddCollectionMembersRequest = strictStruct({
	kind: Schema.Literal("add"),
	entityIds: Schema.NonEmptyArray(EntityId),
});

const FillCollectionRequest = strictStruct({
	collectionId: EntityId,
	kind: Schema.Literal("fill"),
});

const RemoveCollectionMembersRequest = strictStruct({
	collectionId: EntityId,
	kind: Schema.Literal("remove"),
	entityIds: Schema.NonEmptyArray(EntityId),
});

export const ChangeCollectionMembersRequest = Schema.Union([
	AddCollectionMembersRequest,
	FillCollectionRequest,
	RemoveCollectionMembersRequest,
]);

export type ChangeCollectionMembersRequest = Schema.Schema.Type<
	typeof ChangeCollectionMembersRequest
>;

export const ChangeCollectionMembersOutcome = Schema.Union([
	strictStruct({ kind: Schema.Literal("changed") }),
	strictStruct({ kind: Schema.Literal("cancelled") }),
]);

export type ChangeCollectionMembersOutcome = Schema.Schema.Type<
	typeof ChangeCollectionMembersOutcome
>;

const changeCollectionMembersScreen = hostScreen(
	"change-collection-members-screen",
	ChangeCollectionMembersOutcome,
);

export const PluginBridgeChangeCollectionMembersScreen = Schema.Union([
	changeCollectionMembersScreen.request(AddCollectionMembersRequest.fields),
	changeCollectionMembersScreen.request(FillCollectionRequest.fields),
	changeCollectionMembersScreen.request(RemoveCollectionMembersRequest.fields),
]);

export const PluginBridgeChangeCollectionMembersScreenCancel = changeCollectionMembersScreen.cancel;

export const PluginBridgeChangeCollectionMembersScreenResult = changeCollectionMembersScreen.result;

export const PluginBridgePageRefresh = strictStruct({ type: Schema.Literal("page-refresh") });

export type PluginBridgePageRefresh = Schema.Schema.Type<typeof PluginBridgePageRefresh>;

export const PluginBridgeScreenState = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	hasPreviousScreen: Schema.Boolean,
	type: Schema.Literal("screen-state"),
});

export type PluginBridgeScreenState = Schema.Schema.Type<typeof PluginBridgeScreenState>;

export const PLUGIN_HEADER_TITLE_MAX = 120;

/**
 * Display text: a message from a namespace the document receives catalogs for, rendered by the
 * host, or user-authored text such as an item name.
 */
export const PluginHeaderContent = strictStruct({
	title: Schema.Union([
		Message,
		Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(PLUGIN_HEADER_TITLE_MAX))),
	]),
});

export type PluginHeaderContent = Schema.Schema.Type<typeof PluginHeaderContent>;

export const PluginBridgeHeader = strictStruct({
	index: Schema.Int,
	key: Schema.String,
	type: Schema.Literal("header"),
	header: Schema.NullOr(PluginHeaderContent),
});

export type PluginBridgeHeader = Schema.Schema.Type<typeof PluginBridgeHeader>;

/**
 * Where an inline frame sits in the window. The host sends it while an open overlay lends the frame
 * the whole window, so the content keeps its place behind the overlay. Everything outside the
 * visible band is scrolled out of view in the host page.
 */
export const PluginBridgeInlineBox = strictStruct({
	top: Schema.Finite,
	left: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
	visibleTop: Schema.Finite,
	visibleBottom: Schema.Finite,
});

export type PluginBridgeInlineBox = Schema.Schema.Type<typeof PluginBridgeInlineBox>;

export const PluginBridgeViewport = strictStruct({
	type: Schema.Literal("viewport"),
	safeAreaTop: pluginSafeAreaInset,
	safeAreaBottom: pluginSafeAreaInset,
	inlineBox: Schema.optional(PluginBridgeInlineBox),
});

export type PluginBridgeViewport = Schema.Schema.Type<typeof PluginBridgeViewport>;

export const PluginBridgeTheme = strictStruct({
	mode: PluginThemeMode,
	type: Schema.Literal("theme"),
});

export type PluginBridgeTheme = Schema.Schema.Type<typeof PluginBridgeTheme>;

export const PluginBridgeLocale = strictStruct({
	...pluginBridgeLocaleFields,
	type: Schema.Literal("locale"),
});

export type PluginBridgeLocale = Schema.Schema.Type<typeof PluginBridgeLocale>;

export const PluginBridgeLifecycleClose = strictStruct({
	type: Schema.Literal("lifecycle-close"),
	reason: Schema.Literals(["disposed", "failed"]),
});
