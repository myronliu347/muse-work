import type { AppContext } from "./services/appContext.js";
import type { MobileDevice } from "./services/mobile/authStore.js";

export type HonoEnv = {
  Variables: {
    ctx: AppContext;
    mobileDevice?: MobileDevice;
  };
};
