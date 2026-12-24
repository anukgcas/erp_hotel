// Importing this file registers every module's approval handlers and hooks (OTA availability updates,
// refunds, write-offs, ...). Server actions, pages and tests import it once.
import "./frontoffice";
import "./ota";
import "./stock";
import "./maintenance";
import "./restaurant";
export * as fo from "./frontoffice";
export * as ota from "./ota";
export * as stock from "./stock";
export * as hk from "./housekeeping";
export * as maint from "./maintenance";
export * as rest from "./restaurant";
export * as bar from "./bar";
export * as oversight from "./oversight";
import "./purchase";
export * as purchase from "./purchase";
import "./accounts";
export * as accounts from "./accounts";
import "./rentals";
export * as rentals from "./rentals";
import "./staff";
export * as staff from "./staff";
