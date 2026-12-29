import { expect } from "bun:test";

import { layer } from "@ryot-io/testing/effect-test";
import { Effect, FileSystem, Option, PlatformError } from "effect";

import { processTreeMemoryBytes } from "./process";

const smaps = `00400000-00452000 r-xp 00000000 08:02 173521 /usr/bin/bun
Size:                328 kB
Pss:                 100 kB
SwapPss:               0 kB
00651000-00652000 r--p 00051000 08:02 173521 /usr/bin/bun
Size:                  4 kB
Pss:                  28 kB
SwapPss:               0 kB
`;

const files = new Map([
	["/proc/7/smaps", smaps],
	["/proc/8/smaps", smaps],
	["/proc/7/task/7/children", "8 "],
]);

const KernelWithoutRollupLive = FileSystem.layerNoop({
	readFileString: (path) => {
		const contents = files.get(path);
		return contents === undefined
			? Effect.fail(
					PlatformError.systemError({
						_tag: "NotFound",
						module: "FileSystem",
						pathOrDescriptor: path,
						method: "readFileString",
					}),
				)
			: Effect.succeed(contents);
	},
});

layer(KernelWithoutRollupLive)((test) => {
	test.effect("measures a process tree on a kernel without smaps_rollup", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			expect(yield* processTreeMemoryBytes(fs, 7)).toEqual(Option.some(256 * 1024));
			expect(yield* processTreeMemoryBytes(fs, 9)).toEqual(Option.none());
		}),
	);
});
