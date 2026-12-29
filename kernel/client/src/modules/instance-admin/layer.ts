import { Layer } from "effect";

import { InstanceAdminService } from "#/modules/instance-admin/service";
import { InstanceAdminSessionService } from "#/modules/instance-admin/session";

export const InstanceAdminLive = InstanceAdminService.layer.pipe(
	Layer.provideMerge(InstanceAdminSessionService.layer),
);
