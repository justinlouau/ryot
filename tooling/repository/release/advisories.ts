import { parseRelease } from "@ryot-io/release-notes/release";
import { Result, Schema } from "effect";

import {
	publishTarget,
	readTexts,
	repository,
	sourceFiles,
	sourcePaths,
	tagExists,
} from "./repository";

const Advisory = Schema.Struct({
	state: Schema.String,
	vulnerabilities: Schema.NullOr(
		Schema.Array(
			Schema.Struct({
				patched_versions: Schema.NullOr(Schema.String),
				vulnerable_version_range: Schema.NullOr(Schema.String),
				vulnerable_functions: Schema.NullOr(Schema.Array(Schema.String)),
				package: Schema.NullOr(
					Schema.Struct({
						name: Schema.NullOr(Schema.String),
						ecosystem: Schema.NullOr(Schema.String),
					}),
				),
			}),
		),
	),
});
type Advisory = typeof Advisory.Type;

const text = (value: null | string | undefined) => value?.trim() ?? "";

function advisoryProblems({ state, vulnerabilities }: Advisory, version: string) {
	if (state === "published") {
		return [];
	}
	const products = vulnerabilities ?? [];
	const patched = products.map((product) => text(product.patched_versions));
	const fillable = products.length === 1 && patched[0] === "";
	return [
		state !== "draft" &&
			(state === "triage" ? "accept the report as a draft" : `it is ${state}, not a draft`),
		products.length === 0 && "add the affected product",
		products.some((product) => text(product.package?.ecosystem) === "") &&
			"set the ecosystem of every affected product, such as Other for Ryot itself",
		products.some((product) => text(product.vulnerable_version_range) === "") &&
			"set the affected versions of every product",
		products.length > 1 && patched.includes("") && "set the patched version of every product",
		products.length > 0 &&
			!fillable &&
			!patched.includes(version) &&
			`no product names ${version} as its patched version`,
	].filter((problem) => problem !== false);
}

const otherPatches = ({ vulnerabilities }: Advisory, version: string) => [
	...new Set(
		(vulnerabilities ?? [])
			.map((product) => text(product.patched_versions))
			.filter((patched) => patched !== "" && patched !== version),
	),
];

type Source = {
	read: (id: string) => Advisory;
	update: (id: string, body: Partial<Advisory>) => Advisory;
};

export function* releaseAdvisories(
	source: Source,
	ids: ReadonlyArray<string>,
	{ version, publish }: Pick<ReturnType<typeof publishTarget>, "publish" | "version">,
) {
	const advisories = [...new Set(ids)].map((id) => ({ id, advisory: source.read(id) }));
	const problems = advisories.flatMap(({ id, advisory }) =>
		[
			ids.indexOf(id) !== ids.lastIndexOf(id) && "keep one release note for it",
			...advisoryProblems(advisory, version),
		]
			.filter((problem) => problem !== false)
			.map((problem) => `${id}: ${problem}`),
	);
	if (problems.length > 0) {
		throw new Error(`Fix these advisories before releasing ${version}:\n${problems.join("\n")}`);
	}
	for (const { id, advisory } of advisories) {
		if (advisory.state === "published") {
			yield { id, manual: false, message: "is already published" };
			continue;
		}
		const others = otherPatches(advisory, version);
		if (others.length > 0) {
			yield {
				id,
				manual: true,
				message: `stays a draft because it is also fixed in ${others.join(", ")}; publish it by hand once every fixed version is out`,
			};
			continue;
		}
		if (!publish) {
			yield { id, manual: false, message: `will be published as fixed in ${version}` };
			continue;
		}
		const products = advisory.vulnerabilities ?? [];
		if (products.some((product) => text(product.patched_versions) === "")) {
			source.update(id, {
				vulnerabilities: products.map((product) => ({
					package: product.package,
					patched_versions: version,
					vulnerable_functions: product.vulnerable_functions,
					vulnerable_version_range: product.vulnerable_version_range,
				})),
			});
		}
		const { state } = source.update(id, { state: "published" });
		if (state !== "published") {
			throw new Error(`GitHub left ${id} ${state} instead of publishing it.`);
		}
		yield { id, manual: false, message: `is published as fixed in ${version}` };
	}
}

if (import.meta.main) {
	const target = publishTarget("advisories.ts", Bun.argv.slice(2), process.env, tagExists);
	const paths = sourcePaths(`releases/${target.version}/*`);
	const release = parseRelease(sourceFiles(paths, await readTexts(paths)));
	if (Result.isFailure(release)) {
		throw new Error(release.failure.join("\n"));
	}
	const request = (id: string, method = "GET", body?: Partial<Advisory>) => {
		const endpoint = `repos/${repository}/security-advisories/${id}`;
		const result = Bun.spawnSync(
			["gh", "api", "--method", method, endpoint, ...(body === undefined ? [] : ["--input", "-"])],
			{ stdin: Buffer.from(body === undefined ? "" : JSON.stringify(body)) },
		);
		if (!result.success) {
			throw new Error(
				`${method} ${id} failed: ${result.stderr.toString()}${result.stdout.toString()}`,
			);
		}
		const response: unknown = JSON.parse(result.stdout.toString());
		if (!Schema.is(Advisory)(response)) {
			throw new Error(`Unexpected GitHub response for ${id}`);
		}
		return response;
	};
	const ids = release.success.fragments.flatMap(({ advisory }) => advisory ?? []);
	if (ids.length === 0) {
		console.log(`${target.version} fixes no security advisories.`);
	}
	const results = releaseAdvisories(
		{ read: (id) => request(id), update: (id, body) => request(id, "PATCH", body) },
		ids,
		target,
	);
	for (const { id, manual, message } of results) {
		console.log(`${manual && target.publish ? "::warning::" : ""}${id} ${message}.`);
	}
}
