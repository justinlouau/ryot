import assert from "node:assert/strict";

import { parseSync } from "oxc-parser";

/** Names only tests use that production code must keep, each with the reason it stays there. */
const allowed: ReadonlyArray<{
	readonly file: string;
	readonly reason: string;
	readonly names: ReadonlyArray<string>;
}> = [
	{
		names: ["oauthStorageLayer"],
		file: "kernel/client/src/modules/auth/oauth-storage.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["clientStorageLayer"],
		file: "kernel/client/src/persistence/storage.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["oauthTokenServiceLayer"],
		file: "kernel/client/src/modules/auth/token-service.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["makePluginCatalogEventsLayer"],
		file: "kernel/client/src/modules/plugins/catalog/events.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["PluginCronService.trigger"],
		file: "kernel/backend/src/modules/scheduler/plugin-cron.ts",
		reason: "The test server triggers a single cron without starting the wall-clock scheduler.",
	},
	{
		names: ["SandboxWorkflowPinning.resolvePayload"],
		file: "kernel/backend/src/modules/scripts/executions/workflow.ts",
		reason:
			"The test server must resolve the active script before dispatching an exact pinned execution.",
	},
	{
		names: ["SandboxSidecarSupervisor.snapshot"],
		file: "kernel/sandbox/src/host/supervisor.ts",
		reason: "The operational load gate samples the live sidecar execution counters.",
	},
	{
		names: ["PluginDraftService.create"],
		file: "kernel/backend/src/modules/plugins/drafts/service.ts",
		reason:
			"Draft integration tests supply source trees, including invalid ones that templates cannot produce.",
	},
	{
		names: ["type PluginBridgeCatalog"],
		file: "packages/plugin-client-contract/src/bridge/lifecycle.ts",
		reason: "The published client testing API accepts catalogs from plugin authors.",
	},
	{
		names: ["pluginText"],
		file: "packages/plugin-client-sdk/src/i18n/messages.ts",
		reason: "The published testing API renders plugin messages outside React.",
	},
	{
		names: ["PluginViewportProvider"],
		file: "packages/plugin-client-sdk/src/navigation/routing.tsx",
		reason: "The published testing API supplies viewport values without a running host.",
	},
];

const root = new URL("../..", import.meta.url).pathname;
const publicPackages = [
	"plugin-backend-sdk",
	"plugin-client-sdk",
	"plugin-ui-sdk",
	"plugin-kit",
	"cli",
	"ryotql",
	"i18n",
	"ts-utils",
].map((name) => "packages/" + name);
function* targets(value: unknown): Generator<string> {
	if (typeof value === "string") {
		yield value;
	} else if (value !== null && typeof value === "object") {
		for (const child of Object.values(value)) {
			yield* targets(child);
		}
	}
}
const entries = new Set<string>();
const manifests: readonly unknown[] = await Promise.all(
	publicPackages.map((directory) => Bun.file(root + directory + "/package.json").json()),
);
for (const [index, directory] of publicPackages.entries()) {
	const manifest = manifests[index];
	assert.ok(manifest && typeof manifest === "object" && "exports" in manifest);
	for (const path of targets(manifest.exports)) {
		const glob = new Bun.Glob(path.replace(/^\.\//, ""));
		for (const file of glob.scanSync({ cwd: root + directory })) {
			entries.add(directory + "/" + file);
		}
	}
}
const excluded =
	/(^e2e\/|\/unused-code\.ts$|\.generated\.|\.(test|spec|measure|type-test)(-\w+)?\.tsx?$|-types\.ts$|(\/|\.)(test-support|test-utils|testing)\.tsx?$|\.test-layer\.tsx?$|^kernel\/client\/src\/routes\/-route-fixtures\.ts$|\/(drizzle|fixtures|test|tests|testing|test-fixtures|test-support|plugin-templates)\/)/;
// Raw SQL names tables, frameworks load route and configuration modules by path, and commands run
// tooling modules.
const notDeclaring =
	/(^tooling\/|\/schema\/tables\/|\/routes\/|^apps\/website\/app\/root\.tsx$|\.config\.ts$)/;

const listed = Bun.spawnSync(
	["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx"],
	{ cwd: root },
);
assert.ok(listed.success, listed.stderr.toString());
const candidates = listed.stdout
	.toString()
	.split("\0")
	.filter((file) => file !== "" && !excluded.test(file));

type Node = Readonly<Record<string, unknown>> & {
	readonly end: number;
	readonly type: string;
	readonly start: number;
};
type Declaration = {
	readonly node: Node;
	readonly file: string;
	readonly line: number;
	readonly name: string;
	readonly label: string;
	readonly service?: string;
	readonly shadow?: boolean;
};

const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const isNode = (value: unknown): value is Node =>
	typeof value === "object" &&
	value !== null &&
	"type" in value &&
	typeof value.type === "string" &&
	"start" in value;
const nodesOf = (value: unknown): ReadonlyArray<Node> =>
	(isArray(value) ? value : [value]).filter(isNode);

function* descendants(start: unknown): Generator<Node> {
	const pending: unknown[] = [start];
	while (pending.length > 0) {
		const value = pending.pop();
		if (isArray(value)) {
			pending.push(...value);
		} else if (isNode(value)) {
			yield value;
			pending.push(...Object.values(value));
		}
	}
}

const nameOf = (value: unknown) => {
	const [node] = nodesOf(value);
	return node?.type === "Identifier" && typeof node["name"] === "string" ? node["name"] : null;
};

const variablesOf = (statement: Node) =>
	statement.type === "VariableDeclaration" ? nodesOf(statement["declarations"]) : [];

const exportedNames = (statement: Node) => {
	const [declaration] = nodesOf(statement["declaration"]);
	if (statement.type !== "ExportNamedDeclaration" || declaration === undefined) {
		return [];
	}
	const variables = variablesOf(declaration);
	return (variables.length > 0 ? variables : [declaration]).flatMap(({ id }) => nameOf(id) ?? []);
};

const propertyName = (key: unknown) => {
	const [node] = nodesOf(key);
	return node?.type === "Literal" && typeof node["value"] === "string"
		? node["value"]
		: nameOf(node);
};

function* serviceMembers(source: string, program: Node) {
	for (const node of descendants(program)) {
		const [parent] = nodesOf(node["superClass"]);
		const service = nameOf(node["id"]);
		if (
			node.type !== "ClassDeclaration" ||
			!service ||
			!parent ||
			!/^Context\.Service\s*</.test(source.slice(parent.start, parent.end))
		) {
			continue;
		}
		for (const options of nodesOf(parent["arguments"])) {
			const property = nodesOf(options["properties"]).find(
				(item) => nameOf(item["key"]) === "make",
			);
			const [make] = nodesOf(property?.["value"]);
			const [factory] = nodesOf(make?.["arguments"]);
			const [body] = nodesOf(factory?.["body"]);
			const result = nodesOf(body?.["body"]).find((item) => item.type === "ReturnStatement");
			const [returned] = nodesOf(result?.["argument"] ?? body ?? factory);
			for (const member of nodesOf(returned?.["properties"])) {
				const name = propertyName(member["key"]);
				if (name) {
					yield { name, service, node: member, label: service + "." + name };
				}
			}
		}
	}
}

const declarations: Declaration[] = [];
const reads = new Map<string, Set<string>>();
const namesByFile = new Map<string, Set<string>>();
const dependencies = new Map<string, Set<string>>();
const typeUses = new Set<string>();
const uses = new Map<string, { readonly file: string; readonly start: number }[]>();
const importedNames = new Map<string, Set<string>>();
const dynamicImports = new Map<string, Set<string>>();
const barrelExports = new Map<string, Set<string>>();
const present = await Promise.all(candidates.map((file) => Bun.file(root + file).exists()));
const files = candidates.filter((_, index) => present[index]);
const sources = await Promise.all(files.map((file) => Bun.file(root + file).text()));
const add = (map: Map<string, Set<string>>, key: string, value: string) => {
	let values = map.get(key);
	if (!values) {
		values = new Set();
		map.set(key, values);
	}
	values.add(value);
};
const publicModules = new Set(entries);
const adapters = new Map<string, Set<string>>();
const callers = new Map<string, Set<string>>();
for (const [index, file] of files.entries()) {
	const source = sources[index] ?? "";
	const { program } = parseSync(file, source);
	const [module] = nodesOf(program);
	assert.ok(module);
	const members = notDeclaring.test(file) ? [] : [...serviceMembers(source, module)];
	const names = new Set<string>();
	const aliases = new Map<string, string>();
	namesByFile.set(file, names);
	for (const statement of nodesOf(module["body"])) {
		if (statement.type === "ImportDeclaration") {
			for (const specifier of nodesOf(statement["specifiers"])) {
				const imported = nameOf(specifier["imported"]);
				const local = nameOf(specifier["local"]);
				if (imported && local) {
					aliases.set(local, imported);
					add(importedNames, imported, file);
				}
			}
			continue;
		}
		if (statement.type === "ExportNamedDeclaration") {
			for (const specifier of nodesOf(statement["specifiers"])) {
				const local = nameOf(specifier["local"]);
				if (local) {
					add(importedNames, local, file);
					if (entries.has(file)) {
						typeUses.add(local);
					}
				}
			}
		}
		if (statement.type === "ExportAllDeclaration") {
			const target = propertyName(statement["source"]);
			if (target?.startsWith(".")) {
				const base = new URL(target, "file:///" + file).pathname.slice(1);
				for (const suffix of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
					add(barrelExports, file, base + suffix);
				}
			}
		}
		const [declaration] = nodesOf(statement["declaration"]);
		const exported = exportedNames(statement);
		const service = declaration?.type === "ClassDeclaration" ? nameOf(declaration["id"]) : null;
		const references = new Set<string>();
		const accesses = new Set<string>();
		for (const node of descendants(statement)) {
			if (node.type === "ImportExpression") {
				const target = propertyName(node["source"]);
				if (target?.startsWith(".")) {
					add(dynamicImports, new URL(target, "file:///" + file).pathname.slice(1), file);
				}
			}
			const name = node.type === "Literal" ? node["value"] : node["name"];
			if (typeof name === "string" && /^[\w$]+$/.test(name)) {
				let locations = uses.get(name);
				if (!locations) {
					locations = [];
					uses.set(name, locations);
				}
				locations.push({ file, start: node.start });
				if (node.type === "Identifier") {
					names.add(aliases.get(name) ?? name);
					references.add(name);
				}
			}
			if (node.type === "TSTypeReference") {
				const [typeName] = nodesOf(node["typeName"]);
				const ref = nameOf(typeName) ?? nameOf(typeName?.["right"]);
				if (ref) {
					typeUses.add(aliases.get(ref) ?? ref);
				}
			}
			if (node.type === "TSIndexedAccessType" && declaration?.type === "TSTypeAliasDeclaration") {
				const [object] = nodesOf(node["objectType"]);
				const ref = nameOf(object?.["typeName"]);
				if (ref) {
					for (const alias of exported) {
						add(dependencies, alias, ref);
					}
				}
			}
			if (node.type === "MemberExpression") {
				const [key] = nodesOf(node["property"]);
				if (!node["computed"] || key?.type === "Literal") {
					const access = propertyName(key);
					if (access) {
						accesses.add(access);
					}
				}
			}
			if (node.type === "ObjectPattern") {
				for (const property of nodesOf(node["properties"])) {
					const access = propertyName(property["key"]);
					if (access) {
						accesses.add(access);
					}
				}
			}
		}
		for (const access of accesses) {
			add(reads, access, file);
		}
		if (members.length > 0) {
			// A co-located handler counts only when a production caller reaches it from another file.
			for (const adapter of [
				...exported,
				...variablesOf(statement).flatMap(({ id }) => nameOf(id) ?? []),
			]) {
				for (const ref of references) {
					if (ref !== adapter) {
						add(callers, file + ":" + ref, adapter);
					}
				}
				for (const member of members) {
					if (
						service !== member.service &&
						references.has(member.service) &&
						accesses.has(member.name)
					) {
						add(adapters, file + ":" + member.label, adapter);
					}
				}
			}
		}
		if (notDeclaring.test(file)) {
			continue;
		}
		for (const name of exported) {
			const shadow =
				declaration?.type === "TSTypeAliasDeclaration" &&
				source.slice(statement.start, statement.end).replaceAll(/\s/g, "").replace(/;$/, "") ===
					"exporttype" + name + "=Schema.Schema.Type<typeof" + name + ">";
			declarations.push({
				file,
				name,
				shadow,
				node: statement,
				label: shadow ? "type " + name : name,
				line: source.slice(0, statement.start).split("\n").length,
			});
		}
	}
	if (!notDeclaring.test(file)) {
		for (const member of members) {
			declarations.push({
				...member,
				file,
				line: source.slice(0, member.node.start).split("\n").length,
			});
		}
	}
}

for (const entry of publicModules) {
	for (const target of barrelExports.get(entry) ?? []) {
		publicModules.add(target);
	}
}
const external = (name: string, file: string) =>
	[...(importedNames.get(name) ?? [])].some((other) => other !== file);
const hasCaller = (file: string, label: string) => {
	const pending = new Set(adapters.get(file + ":" + label));
	for (const name of pending) {
		if (external(name, file)) {
			return true;
		}
		for (const caller of callers.get(file + ":" + name) ?? []) {
			pending.add(caller);
		}
	}
	return false;
};
const unused = declarations.filter(({ file, name, node, label, shadow, service }) => {
	if (publicModules.has(file)) {
		return false;
	}
	if (service) {
		if (hasCaller(file, label)) {
			return false;
		}
		return ![...(reads.get(name) ?? [])].some((other) => {
			if (other === file) {
				return false;
			}
			const names = namesByFile.get(other);
			return (
				names !== undefined &&
				(names.has(service) || [...names].some((alias) => dependencies.get(alias)?.has(service)))
			);
		});
	}
	if (shadow) {
		return !typeUses.has(name);
	}
	if (publicPackages.some((directory) => file.startsWith(directory + "/"))) {
		const consumers = dynamicImports.get(file.replace(/\.tsx?$/, ""));
		return (
			!external(name, file) &&
			![...(consumers ?? [])].some((consumer) => reads.get(name)?.has(consumer))
		);
	}
	return !(uses.get(name) ?? []).some(
		(use) => use.file !== file || use.start < node.start || use.start >= node.end,
	);
});
const isAllowed = ({ file, label }: Declaration) =>
	allowed.some((entry) => entry.file === file && entry.names.includes(label));
const stale = allowed.flatMap(({ file, names }) =>
	names
		.filter((name) => !unused.some((item) => item.file === file && item.label === name))
		.map((name) => `${file}  ${name}`),
);
assert.deepEqual(stale, [], "Remove these entries from tooling/repository/unused-code.ts.");
const violations = unused.filter((item) => !isAllowed(item));
assert.equal(
	violations.length,
	0,
	[
		"Production code never uses these exports and service methods. Remove them with the tests that only cover them, or add a reasoned entry to tooling/repository/unused-code.ts.",
		...violations.map(({ file, line, label }) => `${file}:${line}  ${label}`),
	].join("\n"),
);
