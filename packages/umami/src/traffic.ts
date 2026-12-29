export const recipient = "https://umami.diptesh.me";
export const landing = "65cf9bb3-381b-4ea4-b87d-b40a23a0204f";
export const documentation = "fc1195f5-a3d3-41d7-9c94-022e4e6c1c1b";

export const marketingHost = (hostname: string) =>
	hostname === "ryot.io" || hostname === "www.ryot.io";

export function referringOrigin(referrer: string) {
	if (!URL.canParse(referrer)) {
		return "";
	}
	const { origin, protocol, hostname } = new URL(referrer);
	if (
		!["http:", "https:"].includes(protocol) ||
		!hostname.includes(".") ||
		/[0-9]$/.test(hostname)
	) {
		return "";
	}
	return origin;
}

export function campaign(search: string) {
	const params = new URLSearchParams(search);
	const approved = new URLSearchParams();
	for (const key of ["utm_source", "utm_medium", "utm_campaign"]) {
		const value = params.get(key);
		if (value && /^[a-z][a-z0-9_-]{0,47}$/i.test(value)) {
			approved.set(key, value);
		}
	}
	return approved.toString();
}

export function acquisition(search: string, referrer: string) {
	const tags = new URLSearchParams(campaign(search));
	const domain = referringOrigin(referrer).split("://")[1];
	const source =
		tags.get("utm_source") ??
		[
			"google.com",
			"github.com",
			"selfh.st",
			"reddit.com",
			"docs.ryot.io",
			"duckduckgo.com",
			"news.ycombinator.com",
			"openalternative.co",
			"bing.com",
		].find((host) => domain === host || domain?.endsWith("." + host));
	if (source) {
		tags.set("utm_source", source.replaceAll(".", "-"));
	}
	return tags.toString();
}
