import { getApiBaseUrl } from "../api/client";

/** Public URL for the hosted Telestroke User Manual PDF */
export const getUserManualUrl = () =>
  `${getApiBaseUrl().replace(/\/$/, "")}/api/user-manual`;
