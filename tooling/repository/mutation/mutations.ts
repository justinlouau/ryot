import { sortBy } from "@ryot-io/ts-utils/lodash";
import { type Expression, parseSync, type Span, Visitor } from "oxc-parser";

export type Mutation = {
	readonly end: number;
	readonly text: string;
	readonly line: number;
	readonly start: number;
	readonly summary: string;
};

const operators: Readonly<Record<string, string>> = {
	">": ">=",
	"<": "<=",
	">=": ">",
	"<=": "<",
	"&&": "||",
	"||": "&&",
	"??": "&&",
	"===": "!==",
	"!==": "===",
};

const removable = new Set(["CallExpression", "AwaitExpression", "YieldExpression"]);

/** Small breaks a good test should notice, in source order. */
export const findMutations = (file: string, source: string): ReadonlyArray<Mutation> => {
	const mutations: Array<Mutation> = [];
	const typeLiterals = new Set<number>();
	const add = ({ end, start }: Span, text: string, summary: string) =>
		mutations.push({ end, text, start, summary, line: source.slice(0, start).split("\n").length });
	const swapOperator = (node: {
		readonly left: Span;
		readonly right: Span;
		readonly operator: string;
	}) => {
		const text = operators[node.operator];
		if (text !== undefined) {
			const start = source.indexOf(node.operator, node.left.end);
			add({ start, end: start + node.operator.length }, text, `${node.operator} became ${text}`);
		}
	};
	const negate = (test: Expression) => {
		if (test.type !== "BinaryExpression" && test.type !== "LogicalExpression") {
			add(test, `!(${source.slice(test.start, test.end)})`, "condition reversed");
		}
	};
	const { program } = parseSync(file, source);
	new Visitor({
		BinaryExpression: swapOperator,
		LogicalExpression: swapOperator,
		IfStatement: ({ test }) => {
			negate(test);
		},
		ConditionalExpression: ({ test }) => {
			negate(test);
		},
		TSLiteralType: ({ literal }) => {
			typeLiterals.add(literal.start);
		},
		Literal: (node) => {
			if (typeof node.value === "boolean" && !typeLiterals.has(node.start)) {
				add(node, String(!node.value), `${node.value} became ${!node.value}`);
			}
		},
		ExpressionStatement: (node) => {
			const { expression } = node;
			const isSuper = expression.type === "CallExpression" && expression.callee.type === "Super";
			if (removable.has(expression.type) && !isSuper) {
				add(node, ";", "step removed");
			}
		},
	}).visit(program);
	return sortBy(mutations, ({ start }) => start);
};
