import { enabled, eventsFor, outboundEvent, pageView } from "@ryot-io/umami/browser";
import { acquisition, campaign, landing } from "@ryot-io/umami/traffic";

import { installGuideUrl } from "~/lib/general";

export const homeEvent = eventsFor(landing, "/");
export const checkoutEvent = eventsFor(landing, "/checkout");

export function checkoutSource() {
	return enabled(landing) ? campaign(remember("ryot-source") ?? "") : "";
}

export function startSignIn(method: "email" | "google") {
	if (!enabled(landing)) {
		return;
	}
	remember("ryot-login", method);
	homeEvent("sign-in-started", { method });
}

export function finishSignIn(failed = false) {
	if (!enabled(landing)) {
		return;
	}
	const method = remember("ryot-login");
	if (method === "google" || method === "email") {
		remember("ryot-login", "done");
		if (failed) {
			homeEvent("sign-in-failed", { method, reason: "authentication" });
		} else {
			homeEvent("sign-in-completed", { method });
		}
	}
}

export function trackMarketing(path: string) {
	if (!enabled(landing)) {
		return undefined;
	}
	const article = document.querySelector("article.prose");
	if (path !== "/" && path !== "/pricing-promise" && !(article && path.startsWith("/blog/"))) {
		return undefined;
	}
	pageView(landing, path);
	const source = acquisition(location.search, document.referrer);
	if (source && !checkoutSource()) {
		remember("ryot-source", source);
	}
	const track = eventsFor(landing, path);
	const sections = document.querySelectorAll("main section[id], #more > div div[id]");
	const sectionIds = new Set(Array.from(sections, (section) => section.id));
	const click = (e: MouseEvent) => {
		const link = e.target instanceof Element ? e.target.closest("a") : null;
		if (!link) {
			return;
		}
		const section = link.closest(".hero") ? "hero" : (link.closest("section")?.id ?? "page");
		const placement = link.closest("header, footer")?.localName ?? (article ? "blog" : section);
		const details = { placement };
		if (link.origin !== location.origin) {
			const name = outboundEvent(link);
			if (name) {
				track(link.href === installGuideUrl ? "install-guide-clicked" : name, details);
			}
		} else if (link.pathname === "/pricing-promise") {
			track("pricing-promise-clicked", details);
		} else if (link.pathname === "/support") {
			track("support-clicked", details);
		} else if (link.hasAttribute("data-trial")) {
			track("trial-clicked", details);
		} else if (sectionIds.has(link.hash.slice(1))) {
			track("navigation-clicked", { placement, destination: link.hash.slice(1) });
		} else if (article && link.pathname === "/") {
			track("website-clicked", details);
		}
	};
	document.addEventListener("click", click, true);
	const targets = new Map<Element, () => void>();
	for (const element of sections) {
		const section = element.id;
		const target = element.querySelector("h2,h3");
		if (target) {
			targets.set(target, () =>
				section === "pricing" ? track("pricing-viewed") : track("section-viewed", { section }),
			);
		}
	}
	document
		.querySelectorAll(".qa h3")
		.forEach((heading, index) =>
			targets.set(heading, () => track("faq-viewed", { question: index + 1 })),
		);
	if (article?.lastElementChild) {
		targets.set(article.lastElementChild, () => track("blog-read"));
	}
	const pending = new Map<Element, number>();
	const observer = new IntersectionObserver(
		(entries) => {
			for (const { target, intersectionRatio } of entries) {
				window.clearTimeout(pending.get(target));
				if (intersectionRatio >= 0.5) {
					pending.set(
						target,
						window.setTimeout(() => {
							if (document.visibilityState === "visible") {
								targets.get(target)?.();
								observer.unobserve(target);
							}
						}, 1000),
					);
				}
			}
		},
		{ threshold: 0.5 },
	);
	for (const target of targets.keys()) {
		observer.observe(target);
	}
	return () => {
		observer.disconnect();
		for (const timer of pending.values()) {
			window.clearTimeout(timer);
		}
		document.removeEventListener("click", click, true);
	};
}

function remember(key: string, value?: string) {
	try {
		if (value) {
			sessionStorage.setItem(key, `${Date.now()}:${value}`);
			return value;
		}
		const [time, saved] = sessionStorage.getItem(key)?.split(":") ?? [];
		if (time && Date.now() - Number(time) < 30 * 60_000) {
			return saved;
		}
		sessionStorage.removeItem(key);
		return undefined;
	} catch {
		return undefined;
	}
}
