import { $ } from "bun";
import { Effect, FileSystem, Path } from "effect";

const databaseServer = "postgresql://postgres:postgres@localhost:5432";

const sharedVariables =
	/^(?:RYOT_PLUGIN__|SERVER_ASSISTANT_|SERVER_PRO_KEY$|SERVER_ADMIN_ACCESS_TOKEN$)/;

export const databaseUrl = (database: string) => `${databaseServer}/${database}`;

export const describeCheckout = (input: { readonly root: string; readonly main: string }) => {
	if (input.root === input.main) {
		return {
			...input,
			isMain: true,
			serverPort: 3000,
			clientPort: 3005,
			database: "postgres",
			storage: { bucket: "ryot", endpoint: "http://localhost:9000" },
		};
	}
	const hash = new Bun.CryptoHasher("sha256").update(input.root).digest("hex");
	const slug = input.root
		.slice(input.root.lastIndexOf("/") + 1)
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replaceAll(/^-|-$/g, "")
		.slice(0, 40);
	const name = `ryot-${slug}-${hash.slice(0, 8)}`;
	const serverPort = 20_000 + (Number.parseInt(hash.slice(0, 4), 16) % 1000) * 20;
	return {
		...input,
		serverPort,
		isMain: false,
		clientPort: serverPort + 10,
		database: name.replaceAll("-", "_"),
		storage: { bucket: name, endpoint: "http://localhost:9000" },
	};
};

export type Checkout = ReturnType<typeof describeCheckout>;

export const currentCheckout = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const [root, gitDirectory] = yield* Effect.all([
		Effect.promise(() => $`git rev-parse --show-toplevel`.text()),
		Effect.promise(() => $`git rev-parse --path-format=absolute --git-common-dir`.text()),
	]);
	return describeCheckout({
		root: yield* fs.realPath(root.trim()),
		main: yield* fs.realPath(path.dirname(gitDirectory.trim())),
	});
});

/**
 * The main checkout's `.env` may replace any default. A worktree takes only shared credentials from
 * it, so it never opens the main checkout's database or storage, or sends its notifications.
 */
export const developmentEnv = <Defaults extends Record<string, string>>(
	checkout: Pick<Checkout, "isMain">,
	defaults: Defaults,
	mainEnv: Readonly<Record<string, string | undefined>>,
): Defaults & Record<string, string | undefined> =>
	checkout.isMain
		? { ...defaults, ...mainEnv }
		: {
				...defaults,
				...Object.fromEntries(Object.entries(mainEnv).filter(([key]) => sharedVariables.test(key))),
				SERVER_DISABLE_NOTIFICATIONS: "true",
				RYOT_DEV_SERVER_ENTRY: "src/main.test-support.ts",
			};
