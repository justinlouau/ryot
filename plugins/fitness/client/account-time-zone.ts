import { deviceTimeZone } from "@ryot-io/plugin-client-sdk/plugin";
import { useUserPreferences } from "@ryot-io/plugin-client-sdk/react";

export const useAccountTimeZone = () => useUserPreferences().data?.timeZone ?? deviceTimeZone();
