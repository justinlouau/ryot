import type { RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";

import { useMediaMessages } from "../messages";
import { type LibraryStateData, plainTiles } from "./continue-rail";
import { HomeRail } from "./home-rail";

export function BacklogRail(props: { readonly result: RyotQueryResult<LibraryStateData> }) {
	const text = useMediaMessages();
	return <HomeRail tiles={plainTiles} result={props.result} title={text("home.backlog.title")} />;
}
