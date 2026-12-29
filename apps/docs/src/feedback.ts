import { feedbackPath } from "@ryot-io/product-facts/feedback";
import { postAnonymousJson } from "@ryot-io/ts-utils/anonymous-post";

export function enableFeedback(form: HTMLFormElement, page: string) {
	form.hidden = false;
	const no = form.querySelector("button[type=button]");
	const details = form.querySelector<HTMLElement>("#feedback-details");
	no?.addEventListener("click", () => {
		if (details) {
			details.hidden = !details.hidden;
			no.setAttribute("aria-expanded", String(!details.hidden));
		}
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		if (form.ariaBusy === "true") {
			return;
		}
		const helpful = e.submitter instanceof HTMLButtonElement && e.submitter.value === "yes";
		const reason = form.querySelector("select")?.value;
		const comment = form.querySelector("textarea")?.value.trim();
		const status = form.querySelector("[role=status]");
		if (!status) {
			return;
		}
		form.ariaBusy = "true";
		status.textContent = "Sending…";
		postAnonymousJson(
			new URL(feedbackPath, "https://ryot.io").href,
			{
				page,
				helpful,
				...(!helpful && reason ? { reason } : {}),
				...(!helpful && comment ? { comment } : {}),
			},
			(code) => {
				form.ariaBusy = "false";
				if (code === 204) {
					form.replaceChildren(status);
					status.textContent = "Thanks for your feedback.";
				} else {
					status.textContent = "Couldn't send feedback. Try again.";
				}
			},
		);
	});
}
