/**
 * Version of the /api contract that native clients (the mobile companion app) build against.
 *
 * Bump API_VERSION when a response shape or endpoint a native client relies on changes in a
 * way an older client could not handle (renamed/removed fields, changed semantics). Additive
 * changes (new optional fields, new endpoints) do not need a bump.
 *
 * Raise MIN_SUPPORTED_API_VERSION only when the server drops compatibility with older
 * clients; they read it from GET /api/meta and can ask the user to update.
 */
export const API_VERSION = 1;
export const MIN_SUPPORTED_API_VERSION = 1;
