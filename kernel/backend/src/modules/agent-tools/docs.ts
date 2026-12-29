import { notFound } from "@ryot-io/contract/errors";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Effect } from "effect";

import { docsTopics } from "./agent-docs.generated";
import { sdkReferenceTopics } from "./sdk-reference.generated";

type AgentDocsTopics = typeof sdkReferenceTopics;

export const agentDocsTopics: AgentDocsTopics = [...docsTopics, ...sdkReferenceTopics];

const pageCharacters = 40_000;
const paginate = (content: string) => {
	const pages: string[] = [""];
	for (const line of content.split("\n")) {
		const current = pages.at(-1) ?? "";
		if (current.length > 0 && current.length + line.length + 1 > pageCharacters) {
			pages.push(line);
		} else {
			pages[pages.length - 1] = current.length > 0 ? `${current}\n${line}` : line;
		}
	}
	return pages;
};

export const listedAgentDocs = { topics: agentDocsTopics.map((entry) => entry.topic) };

export const readAgentDocs = (topic: string, page = 1) => {
	const found = agentDocsTopics.find((entry) => entry.topic === topic);
	if (!found) {
		return Effect.fail(notFound(kernelMessage("error.agent-tools.unknown-docs-topic", { topic })));
	}
	const pages = paginate(found.content);
	const content = pages[page - 1];
	return content === undefined
		? Effect.fail(
				notFound(
					kernelMessage("error.agent-tools.docs-page-not-found", {
						topic: found.topic,
						pages: pages.length,
					}),
				),
			)
		: Effect.succeed({ page, content, topic: found.topic, pages: pages.length });
};
