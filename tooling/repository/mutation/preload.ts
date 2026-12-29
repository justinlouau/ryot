import { plugin } from "bun";

/** Swaps the broken source in as the module loads, so the file on disk never changes. */
const { MUTATION_END, MUTATION_FILE, MUTATION_TEXT, MUTATION_START } = process.env;

if (MUTATION_FILE !== undefined && MUTATION_TEXT !== undefined) {
	const source = await Bun.file(MUTATION_FILE).text();
	const contents =
		source.slice(0, Number(MUTATION_START)) + MUTATION_TEXT + source.slice(Number(MUTATION_END));
	plugin({
		name: "mutation",
		setup: (build) => {
			build.onLoad({ filter: new RegExp(`${RegExp.escape(MUTATION_FILE)}$`) }, () => ({
				contents,
				loader: MUTATION_FILE.endsWith("x") ? "tsx" : "ts",
			}));
		},
	});
}
