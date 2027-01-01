import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { AssistantTranscriptTurn } from "@ryot-io/ryotql-recipes/assistant";

export type AssistantMood = "done" | "idle" | "oops" | "waiting" | "working" | "thinking";

export const assistantMoodLabels: Record<AssistantMood, Message> = {
	done: kernelMessage("client.assistant.mood.done"),
	idle: kernelMessage("client.assistant.mood.idle"),
	oops: kernelMessage("client.assistant.mood.oops"),
	working: kernelMessage("client.assistant.mood.working"),
	thinking: kernelMessage("client.assistant.mood.thinking"),
	waiting: kernelMessage("client.assistant.activity.needs-approval"),
};

export const turnMood = (turn: undefined | AssistantTranscriptTurn): AssistantMood => {
	if (turn === undefined) {
		return "idle";
	}
	if (turn.status === "awaiting-approval" || turn.status === "awaiting-input") {
		return "waiting";
	}
	if (turn.status === "failed") {
		return "oops";
	}
	if (turn.status !== "queued" && turn.status !== "running") {
		return "idle";
	}
	if (turn.entries.length === 0) {
		return "working";
	}
	const last = turn.entries[turn.entries.length - 1];
	if (last.kind !== "steps" || last.steps.length === 0) {
		return "working";
	}
	return last.steps[last.steps.length - 1].kind === "reasoning" ? "thinking" : "working";
};
