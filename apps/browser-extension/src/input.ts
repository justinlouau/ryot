import { Effect } from "effect";
import { browser } from "wxt/browser";

const IDLE_SECONDS = 60;

export const input = {
	state: Effect.tryPromise(() => browser.idle.queryState(IDLE_SECONDS)),
	watch: (changed: () => void) => {
		browser.idle.setDetectionInterval(IDLE_SECONDS);
		browser.idle.onStateChanged.addListener(changed);
	},
};
