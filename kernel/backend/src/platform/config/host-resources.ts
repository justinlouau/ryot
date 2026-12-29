import { Context } from "effect";

/** The memory and processors this server may use: its container's limits, or else the machine's. */
export const HostResources = Context.Reference<{
	readonly processors: number;
	readonly memoryBytes: number;
}>("@ryot-io/kernel-backend/platform/config/host-resources/HostResources", {
	defaultValue: () => ({
		memoryBytes: process.constrainedMemory(),
		processors: navigator.hardwareConcurrency,
	}),
});
