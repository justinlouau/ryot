import { TrendingRail } from "../../home/trending-rail";
import { useMediaMessages } from "../../messages";

export default function MediaTrendingSection() {
	const text = useMediaMessages();
	return <TrendingRail placement={{ kind: "section", empty: text("home.trending.empty") }} />;
}
