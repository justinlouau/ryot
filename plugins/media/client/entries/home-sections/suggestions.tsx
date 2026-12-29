import { SuggestionsRail } from "../../home/suggestions-rail";
import { useMediaMessages } from "../../messages";

export default function MediaSuggestionsSection() {
	const text = useMediaMessages();
	return <SuggestionsRail placement={{ kind: "section", empty: text("home.suggestions.empty") }} />;
}
