import { docsOrigin } from "@ryot-io/product-facts/feedback";
import { eventsFor, outboundEvent, pageView } from "@ryot-io/umami/browser";
import { documentation } from "@ryot-io/umami/traffic";

import { enableFeedback } from "./feedback";

function trackDocs(page: string) {
	const track = eventsFor(documentation, page);
	if (page === "/404") {
		track("page-missing");
		return;
	}
	pageView(documentation, page);
	const search = document.querySelector("#starlight__search");
	if (search) {
		const seen = new WeakSet<Element>();
		new MutationObserver(() => {
			const list = search.querySelector(".pagefind-ui__results");
			if (!list || seen.has(list)) {
				return;
			}
			seen.add(list);
			const count = list.children.length;
			track("search-completed", { results: count >= 5 ? "5+" : String(count) });
			if (count === 0) {
				track("search-empty", { section: page.split("/").find(Boolean) ?? "home" });
			}
		}).observe(search, { subtree: true, childList: true });
	}
	const examples = document.querySelectorAll(".expressive-code .copy");
	for (const [index, example] of examples.entries()) {
		new MutationObserver((changes) => {
			if (
				changes.some((change) =>
					Array.from(change.addedNodes).some(
						(node) => node instanceof Element && node.matches(".feedback"),
					),
				)
			) {
				track(
					example.closest("[data-install-compose]") ? "install-compose-copied" : "code-copied",
					{ example: index + 1 },
				);
			}
		}).observe(example, { subtree: true, childList: true });
	}
	document.addEventListener(
		"click",
		(e) => {
			const link = e.target instanceof Element ? e.target.closest("a") : null;
			if (!link) {
				return;
			}
			const { hostname, pathname } = link;
			const list = link.closest(".pagefind-ui__results");
			if (list) {
				const result = link.closest(".pagefind-ui__result");
				if (result && hostname === location.hostname) {
					track("search-result-clicked", {
						destination: pathname.replace(/\.html$/, ""),
						position: Array.from(list.children).indexOf(result) + 1,
					});
				}
			} else if (hostname === "ryot.io") {
				if (pathname === "/support") {
					track("support-clicked");
				} else if (pathname === "/") {
					track(page === "/self-hosting/pro-key" ? "pro-clicked" : "website-clicked");
				}
			} else if (hostname !== location.hostname) {
				const name = outboundEvent(link);
				if (name) {
					track(name);
				}
			}
		},
		true,
	);
}

const page = document.querySelector<HTMLElement>("[data-doc-page]")?.dataset.docPage;
const form = document.querySelector<HTMLFormElement>("#docs-feedback");
if (page && location.origin === docsOrigin) {
	trackDocs(page);
	if (form) {
		enableFeedback(form, page);
	}
}
