import { Effect, Layer } from "effect";

import { AuthUserBootstrapSchedulerLive } from "#modules/accounts/provisioning/layer";
import { ReleaseNotesCatalog } from "#modules/accounts/release-notes/catalog";

import { LifecycleWriteGuard } from "./lifecycle-write-guard";
import { makeOAuthProvisioningService } from "./oauth-provisioning";
import { AuthRepository } from "./repository";
import { AuthService } from "./service";

export const AuthServiceLive = AuthService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthRepository.layer,
			ReleaseNotesCatalog.layer,
			LifecycleWriteGuard.layer,
			AuthUserBootstrapSchedulerLive,
		),
	),
);

export const InternalOAuthProvisioningLive = Layer.effectDiscard(
	Effect.flatMap(makeOAuthProvisioningService, (service) => service.provision()),
).pipe(Layer.provide(AuthRepository.layer));
