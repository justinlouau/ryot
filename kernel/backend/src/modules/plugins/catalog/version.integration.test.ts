import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { withLayer } from "@ryot-io/testing/effect-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "../packages/revision.test-support";
import { makeCatalogVersionReader } from "./version";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

withLayer(revisionDatabaseLayer).effect(
	"changes only the affected user's version when their catalog rows change",
	() =>
		Effect.gen(function* () {
			const readVersion = yield* makeCatalogVersionReader;
			const session = yield* DatabaseSession;
			const installed = yield* installRevisionPackage(revisionPackage("versioned"), owner);
			const initial = yield* readVersion(owner);
			const untouched = yield* readVersion(recipient);
			expect(yield* readVersion(owner)).toBe(initial);

			yield* session.run((db) =>
				db
					.update(tables.pluginInstallation)
					.set({ isHidden: true })
					.where(eq(tables.pluginInstallation.id, installed.installation.id)),
			);
			const hidden = yield* readVersion(owner);
			expect(hidden).not.toBe(initial);
			expect(yield* readVersion(recipient)).toBe(untouched);
		}),
);
