import {
	type BunTest,
	type Collector,
	it as fullIt,
	layer as fullLayer,
	type TestContext,
	type TestOptions,
} from "@voila.dev/effect-bun-test";
import { type Duration, Effect, Layer, type Scope } from "effect";

import { testTimeout } from "./test-timeout.js";

export type { TestContext, TestOptions };

const withDefaultTimeout = <T extends TestOptions>(
	timeout: T | number | undefined,
): T | number | undefined => {
	if (testTimeout === undefined) {
		return timeout;
	}
	if (timeout === undefined) {
		return testTimeout;
	}
	if (typeof timeout === "object" && timeout.timeout === undefined) {
		return { ...timeout, timeout: testTimeout };
	}
	return timeout;
};

const wrapTest =
	<R>(test: BunTest.Test<R>): BunTest.Test<R> =>
	(name, self, timeout) =>
		test(name, self, withDefaultTimeout(timeout));

const wrapTester = <R>(tester: BunTest.Tester<R>): BunTest.Tester<R> => {
	const prop: BunTest.Tester<R>["prop"] = (name, arbitraries, self, timeout) =>
		tester.prop(name, arbitraries, self, withDefaultTimeout(timeout));
	return Object.assign(wrapTest(tester), {
		prop,
		skip: wrapTest(tester.skip),
		only: wrapTest(tester.only),
		fails: wrapTest(tester.fails),
		runIf: (condition: unknown) => wrapTest(tester.runIf(condition)),
		skipIf: (condition: unknown) => wrapTest(tester.skipIf(condition)),
		each:
			<T>(cases: ReadonlyArray<T>) =>
			<A, E>(
				name: string,
				self: BunTest.TestFunction<A, E, R, [T, TestContext]>,
				timeout?: number | TestOptions,
			) =>
				tester.each(cases)(name, self, withDefaultTimeout(timeout)),
	});
};

const forwardCollector = (collector: Collector): Collector => {
	function run(
		name: string,
		fn: (ctx: TestContext) => unknown,
		options?: number | TestOptions,
	): void;
	function run(name: string, options: TestOptions, fn: (ctx: TestContext) => unknown): void;
	function run(
		name: string,
		second: TestOptions | ((ctx: TestContext) => unknown),
		third?: number | TestOptions | ((ctx: TestContext) => unknown),
	) {
		if (typeof second === "function") {
			collector(name, second, typeof third === "function" ? undefined : third);
		} else if (typeof third === "function") {
			collector(name, second, third);
		}
	}
	return Object.assign(run, {
		skip: collector.skip,
		only: collector.only,
		todo: collector.todo,
		each: collector.each,
		fails: collector.fails,
		runIf: collector.runIf,
		skipIf: collector.skipIf,
		describe: collector.describe,
	});
};

const wrapMethodsNonLive = <R>(methods: BunTest.MethodsNonLive<R>): BunTest.MethodsNonLive<R> => {
	const nestedLayer: BunTest.MethodsNonLive<R>["layer"] = <R2, E>(
		layer_: Layer.Layer<R2, E, R>,
		options?: { readonly concurrent?: boolean; readonly timeout?: Duration.Input },
	) => {
		const registered = methods.layer(layer_, options);
		function define(f: (it: BunTest.MethodsNonLive<R | R2>) => void): void;
		function define(name: string, f: (it: BunTest.MethodsNonLive<R | R2>) => void): void;
		function define(
			first: string | ((it: BunTest.MethodsNonLive<R | R2>) => void),
			second?: (it: BunTest.MethodsNonLive<R | R2>) => void,
		) {
			if (typeof first === "string") {
				if (second !== undefined) {
					registered(first, (inner) => second(wrapMethodsNonLive(inner)));
				}
			} else {
				registered((inner) => first(wrapMethodsNonLive(inner)));
			}
		}
		return define;
	};
	const prop: BunTest.MethodsNonLive<R>["prop"] = (name, arbitraries, self, timeout) =>
		methods.prop(name, arbitraries, self, withDefaultTimeout(timeout));
	return Object.assign(forwardCollector(methods), {
		prop,
		layer: nestedLayer,
		flakyTest: methods.flakyTest,
		effect: wrapTester(methods.effect),
	});
};

export const layer: typeof fullLayer = <R, E>(
	layer_: Layer.Layer<R, E>,
	options?: {
		readonly concurrent?: boolean;
		readonly memoMap?: Layer.MemoMap;
		readonly timeout?: Duration.Input;
		readonly excludeTestServices?: boolean;
	},
) => {
	const registered = fullLayer(layer_, options);
	function define(f: (it: BunTest.MethodsNonLive<R>) => void): void;
	function define(name: string, f: (it: BunTest.MethodsNonLive<R>) => void): void;
	function define(
		first: string | ((it: BunTest.MethodsNonLive<R>) => void),
		second?: (it: BunTest.MethodsNonLive<R>) => void,
	) {
		if (typeof first === "string") {
			if (second !== undefined) {
				registered(first, (inner) => second(wrapMethodsNonLive(inner)));
			}
		} else {
			registered((inner) => first(wrapMethodsNonLive(inner)));
		}
	}
	return define;
};

const topProp: BunTest.Methods["prop"] = (name, arbitraries, self, timeout) =>
	fullIt.prop(name, arbitraries, self, withDefaultTimeout(timeout));

export const it: BunTest.Methods = Object.assign(forwardCollector(fullIt), {
	layer,
	prop: topProp,
	flakyTest: fullIt.flakyTest,
	live: wrapTester(fullIt.live),
	effect: wrapTester(fullIt.effect),
});

const provideTester = <R, E>(
	tester: BunTest.Tester<Scope.Scope>,
	resolve: () => Layer.Layer<R, E>,
): BunTest.Tester<R | Scope.Scope> => {
	const provide = <A, E2>(effect: Effect.Effect<A, E2, R | Scope.Scope>) =>
		Effect.flatMap(Layer.build(resolve()), (context) => Effect.provide(effect, context));
	const wrap =
		(fn: BunTest.Test<Scope.Scope>): BunTest.Test<R | Scope.Scope> =>
		(name, self, timeout) =>
			fn(name, (ctx) => provide(self(ctx)), timeout);
	const prop: BunTest.Tester<R | Scope.Scope>["prop"] = (name, arbitraries, self, timeout) =>
		tester.prop(name, arbitraries, (values, ctx) => provide(self(values, ctx)), timeout);
	return Object.assign(wrap(tester), {
		prop,
		skip: wrap(tester.skip),
		only: wrap(tester.only),
		fails: wrap(tester.fails),
		runIf: (condition: unknown) => wrap(tester.runIf(condition)),
		skipIf: (condition: unknown) => wrap(tester.skipIf(condition)),
		each:
			<T>(cases: ReadonlyArray<T>) =>
			<A, E2>(
				name: string,
				self: BunTest.TestFunction<A, E2, R | Scope.Scope, [T, TestContext]>,
				timeout?: number | TestOptions,
			) =>
				tester.each(cases)(name, (value, ctx) => provide(self(value, ctx)), timeout),
	});
};

export const withLayer = <R, E>(source: Layer.Layer<R, E> | (() => Layer.Layer<R, E>)) => {
	const resolve = () => (typeof source === "function" ? source() : source);
	return { live: provideTester(it.live, resolve), effect: provideTester(it.effect, resolve) };
};
