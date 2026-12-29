import { Effect } from "@ryot-io/plugin-kit/effect";

type Song = { readonly title: string; readonly videoId: string };
type Video = {
	readonly title: string;
	readonly length?: string;
	readonly videoId: string;
	readonly percent?: number;
};

export const musicHistoryResponse = (
	day: string,
	songs: readonly Song[],
	notices: readonly unknown[] = [],
) => ({
	contents: {
		singleColumnBrowseResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						content: {
							sectionListRenderer: {
								contents: [
									...notices,
									{
										musicShelfRenderer: {
											title: { runs: [{ text: day }] },
											contents: songs.map(({ title, videoId }) => ({
												musicResponsiveListItemRenderer: {
													playlistItemData: { videoId },
													flexColumns: [
														{
															musicResponsiveListItemFlexColumnRenderer: {
																text: { runs: [{ text: title }] },
															},
														},
													],
												},
											})),
										},
									},
								],
							},
						},
					},
				},
			],
		},
	},
});

/** The notice YouTube Music shows, above any older plays, while the watch history is off. */
export const historyOffNotice = {
	musicNotifierShelfRenderer: {
		title: {
			runs: [{ text: "Turn on your YouTube watch history to keep personalized music up to date." }],
		},
		buttons: [
			{
				buttonRenderer: {
					command: {
						urlEndpoint: { url: "https://support.google.com/youtubemusic/answer/6364666" },
					},
				},
			},
			{ buttonRenderer: { navigationEndpoint: { accountPrivacySettingsEndpoint: {} } } },
		],
	},
};

const videoCard = ({ title, length, videoId, percent }: Video) => ({
	lockupViewModel: {
		contentId: videoId,
		contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
		metadata: { lockupMetadataViewModel: { title: { content: title } } },
		contentImage: {
			thumbnailViewModel: {
				overlays: [
					{
						thumbnailBottomOverlayViewModel: {
							badges: [{ thumbnailBadgeViewModel: { text: length ?? "10:00" } }],
							...(percent === undefined
								? {}
								: {
										progressBar: {
											thumbnailOverlayProgressBarViewModel: { startPercent: percent },
										},
									}),
						},
					},
				],
			},
		},
	},
});

const shortCard = (videoId: string) => ({
	shortsLockupViewModel: { onTap: { innertubeCommand: { reelWatchEndpoint: { videoId } } } },
});

/** Part of a day of a video history page; YouTube puts its Shorts in a shelf before the videos. */
export const videoHistoryDay = (
	day: string,
	videos: readonly Video[],
	shorts: readonly string[] = [],
) => ({
	itemSectionRenderer: {
		header: { itemSectionHeaderRenderer: { title: { runs: [{ text: day }] } } },
		contents: [{ reelShelfRenderer: { items: shorts.map(shortCard) } }, ...videos.map(videoCard)],
	},
});

export const nextVideoHistoryPage = (token: string) => ({
	continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } },
});

export const videoHistoryResponse = (contents: readonly unknown[]) => ({
	contents: {
		twoColumnBrowseResultsRenderer: {
			tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents } } } }],
		},
	},
});

/** A signed-in client that answers with `music`, for a connection that reads no videos. */
export const musicHistoryClient = (music: () => unknown) => () =>
	Effect.succeed({
		getMusicHistory: () => Effect.sync(music),
		getVideoHistory: () => Effect.die("This connection reads no videos"),
	});
