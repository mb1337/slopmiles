# SlopMiles Agent Guidelines

## Browser Support & Deployment Policy
- **Target Audience:** Single-user self-hosted app accessed over local LAN (`http://`) or Tailscale (`http://` or `https://`).
- **Browser Support:** Modern evergreen browsers only (Chrome, Safari, Firefox, Edge latest). Baseline Newly Available features (e.g., `light-dark()`, `popover`, `field-sizing: content`, `<dialog>.showModal()`, CSS `:has()`, `dvh`/`svh`, ES2024) are safe to use without heavy polyfills. Use lightweight CSS `@supports` or progressive enhancement when a feature has limited cross-browser availability (such as CSS Anchor Positioning or `<input type="checkbox" switch>`).
- **HTTP-LAN Compatibility:** Do not force `Secure`-only cookies (`__Host-` prefix), `Strict-Transport-Security`, or CSP `upgrade-insecure-requests` on plain HTTP requests. Keep clipboard copy helpers resilient when `navigator.clipboard` is unavailable on non-HTTPS LAN origins.

## Native Client API Compatibility
- A native companion app consumes `/api` with `Authorization: Bearer <token>` (contract: `MOBILE_API.md`). Keep every `/api` route working for bearer-authenticated requests; never make one depend on cookies, `Origin`, or browser-only headers.
- When a change to an `/api` response shape or endpoint would break an older native client (renamed/removed fields, changed semantics), bump `API_VERSION` in `shared/apiVersion.ts` and update `MOBILE_API.md`. Additive changes need no bump.
