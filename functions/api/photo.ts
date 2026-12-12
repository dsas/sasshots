import { resolveViaDoh } from "../_lib/address-guard";
import { handlePhotoRequest } from "../_lib/photo-proxy";

export const GET = (r: Request): Promise<Response> =>
  handlePhotoRequest(r, { fetch, resolve: (h) => resolveViaDoh(h, fetch) });
