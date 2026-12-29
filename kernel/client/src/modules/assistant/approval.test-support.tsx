import type {
	AssistantToolCall,
	DecideAssistantToolCallBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import {
	AssistantConversationId,
	AssistantToolCallId,
	AssistantTurnId,
} from "@ryot-io/contract/schema/brands";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { AssistantCallRecord } from "@ryot-io/ryotql-recipes/assistant";
import { Effect } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { AssistantApproval } from "./approval";

export const turnId = AssistantTurnId.make("turn");
export const conversationId = AssistantConversationId.make("conversation");

export const approvalCall = (
	slug: string,
	title: string,
	description: string,
	args: JsonValue,
): AssistantCallRecord => {
	const call: AssistantToolCall = {
		arguments: args,
		hostCallIndex: 0,
		kind: "capability",
		requiresApproval: true,
		parentId: AssistantToolCallId.make("execute"),
		id: AssistantToolCallId.make(`execute:${slug}:0`),
		capability: {
			title,
			description,
			input: { type: "object" },
			source: { kind: "kernel" },
			output: { type: "object" },
			id: kernelCapabilityId(slug),
			hints: { readOnly: false, idempotent: false, destructive: false },
		},
	};
	return { call, turnId, revision: 2, id: call.id, change: null, settled: false, decision: null };
};

export const mountApproval = (record: AssistantCallRecord, error?: AuthenticatedApiError) => {
	const decisions: DecideAssistantToolCallBody[] = [];
	const view = mountHostedTestScreen(
		<AssistantApproval
			catalog={[]}
			call={record}
			state="pending"
			disabled={false}
			conversationId={conversationId}
		/>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeAuthenticatedApiStub({
				assistant: {
					decide: (_scope, request) =>
						Effect.suspend(() => {
							decisions.push(request.payload);
							return error ? Effect.fail(error) : Effect.succeed({ turnId, conversationId });
						}),
				},
			}),
		},
	);

	return { view, decisions };
};
