# SlopMiles Agent Guidelines

## Browser Support & Deployment Policy
- **Target Audience:** Single-user self-hosted app accessed over local LAN (`http://`) or Tailscale (`http://` or `https://`).
- **Browser Support:** Modern evergreen browsers only (Chrome, Safari, Firefox, Edge latest). Baseline Newly Available features (e.g., `light-dark()`, `popover`, `field-sizing: content`, `<dialog>.showModal()`, CSS `:has()`, `dvh`/`svh`, ES2024) are safe to use without heavy polyfills. Use lightweight CSS `@supports` or progressive enhancement when a feature has limited cross-browser availability (such as CSS Anchor Positioning or `<input type="checkbox" switch>`).
- **HTTP-LAN Compatibility:** Do not force `Secure`-only cookies (`__Host-` prefix), `Strict-Transport-Security`, or CSP `upgrade-insecure-requests` on plain HTTP requests. Keep clipboard copy helpers resilient when `navigator.clipboard` is unavailable on non-HTTPS LAN origins.
