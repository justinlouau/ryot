import { postAnonymousJson } from "@ryot-io/ts-utils/anonymous-post";
import { onCLS, onFCP, onINP, onLCP, onTTFB } from "web-vitals";

import type { documentation } from "./traffic";
import { campaign, landing, marketingHost, recipient, referringOrigin } from "./traffic";

type Data = Record<string, string | number>;

type Website = typeof landing | typeof documentation;

export function eventsFor(website: Website, path: string) {
	return (name: string, data?: Data) => {
		if (enabled(website)) {
			send(website, path, { name, data });
		}
	};
}

export function enabled(website: Website) {
	return (
		location.protocol === "https:" &&
		(website === landing ? marketingHost(location.hostname) : location.hostname === "docs.ryot.io")
	);
}

export function outboundEvent({ hostname, pathname }: HTMLAnchorElement) {
	switch (hostname) {
		case "discord.gg":
			return "discord-clicked";
		case "github.com":
			if (pathname.includes("/issues")) {
				return "issues-clicked";
			}
			if (pathname.includes("/edit/")) {
				return "edit-clicked";
			}
			return "github-clicked";
		case "app.ryot.io":
			return "cloud-clicked";
		case "demo.ryot.io":
			return "demo-clicked";
		case "docs.ryot.io":
			return "docs-clicked";
		default:
			return undefined;
	}
}

function send(website: Website, url: string, fields: object, type = "event") {
	const payload = {
		url,
		website,
		hostname: location.hostname,
		language: navigator.language,
		screen: `${screen.width}x${screen.height}`,
		...fields,
	};
	postAnonymousJson(`${recipient}/api/send`, { type, payload });
}

let initial = true;
export function pageView(website: Website, path: string) {
	if (!enabled(website)) {
		return;
	}
	const referrer = referringOrigin(document.referrer);
	const tags = campaign(location.search);
	send(website, tags ? `${path}?${tags}` : path, {
		referrer: initial && referrer !== location.origin ? referrer : undefined,
	});
	if (!initial) {
		return;
	}
	initial = false;
	const metrics: Data = {};
	const start = location.pathname;
	for (const observe of [onCLS, onFCP, onINP, onLCP, onTTFB]) {
		observe(
			({ name, value }) => {
				metrics[name.toLowerCase()] = value;
			},
			{ reportAllChanges: true },
		);
	}
	const flush = () => {
		window.clearTimeout(timer);
		document.removeEventListener("visibilitychange", onVisibility);
		if (location.pathname === start && Object.keys(metrics).length) {
			send(website, path, { ...metrics, duration: Math.round(performance.now()) }, "performance");
		}
	};
	const onVisibility = () => {
		if (document.visibilityState === "hidden") {
			flush();
		}
	};
	const timer = window.setTimeout(flush, 10000);
	document.addEventListener("visibilitychange", onVisibility);
}
