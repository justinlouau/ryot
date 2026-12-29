/** YouTube Music's queue for a video it can play, as `/next` returns it. */
export const youtubeQueue = (videoId: string, length?: string, musicVideoType?: string) => ({
	contents: {
		singleColumnMusicWatchNextResultsRenderer: {
			tabbedRenderer: {
				watchNextTabbedResultsRenderer: {
					tabs: [
						{
							tabRenderer: {
								content: {
									musicQueueRenderer: {
										content: {
											playlistPanelRenderer: {
												contents: [
													{
														playlistPanelVideoRenderer: {
															videoId,
															title: { runs: [{ text: "Title" }] },
															...(length === undefined
																? {}
																: { lengthText: { runs: [{ text: length }] } }),
															thumbnail: {
																thumbnails: [
																	{ width: 853, height: 479, url: "https://i.ytimg.com/queue.jpg" },
																],
															},
															navigationEndpoint: {
																watchEndpoint: {
																	watchEndpointMusicSupportedConfigs: {
																		watchEndpointMusicConfig: { musicVideoType },
																	},
																},
															},
														},
													},
												],
											},
										},
									},
								},
							},
						},
					],
				},
			},
		},
	},
});

/** The queue of a video that is private or gone. */
export const emptyYoutubeQueue = {
	contents: {
		singleColumnMusicWatchNextResultsRenderer: {
			tabbedRenderer: {
				watchNextTabbedResultsRenderer: {
					tabs: [{ tabRenderer: { content: { musicQueueRenderer: {} } } }],
				},
			},
		},
	},
};

/** What `/player` answers a server YouTube takes for a bot, whether or not the video exists. */
export const refusedYoutubePlayer = {
	playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you’re not a bot" },
};
