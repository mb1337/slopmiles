import 'dotenv/config';
import fs from 'node:fs';
import { parseArgs as parseNodeArgs } from 'node:util';
import {
  buildMobilePairingUri,
  isLoopbackServerUrl,
  normalizeServerBaseUrl,
} from '../shared/pairing.js';
import { encodeQrCode, renderQrTerminal } from '../shared/qrCode.js';
import {
  closeDb,
  createAuthLoginCode,
  listAuthSessions,
  revokeAllAuthSessions,
} from './db.js';
import { detectLanIpv4 } from './services/auth.js';

function parseArgs(argv: string[]) {
  const { values } = parseNodeArgs({
    args: argv,
    strict: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      'list-sessions': { type: 'boolean', default: false },
      'revoke-all': { type: 'boolean', default: false },
      'no-qr': { type: 'boolean', default: false },
      url: { type: 'string' },
      ttl: { type: 'string' },
      label: { type: 'string' },
    },
  });
  return {
    help: values.help === true,
    listSessions: values['list-sessions'] === true,
    revokeAll: values['revoke-all'] === true,
    noQr: values['no-qr'] === true,
    url: typeof values.url === 'string' ? values.url : undefined,
    ttl: typeof values.ttl === 'string' ? values.ttl : undefined,
    label: typeof values.label === 'string' ? values.label : undefined,
  };
}

function formatBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function printHelp(): void {
  console.log(`SlopMiles Auth CLI

Usage:
  npm run auth:link [-- --url <base-url>] [--ttl <minutes>] [--label <device-name>]
  npm run auth:link -- --list-sessions
  npm run auth:link -- --revoke-all

Options:
  --url <url>        Base URL for the login link & mobile QR (overrides APP_URL)
  --ttl <minutes>    One-time code expiry in minutes (default: 15)
  --label <name>     Optional label for the created session (e.g. "iPhone")
  --no-qr            Skip printing the mobile pairing QR code
  --list-sessions    Show active signed-in browser sessions
  --revoke-all       Sign out all active browser sessions
  -h, --help         Show this help message
`);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  try {
    if (args.help) {
      printHelp();
      return;
    }

    if (args.listSessions) {
      const sessions = listAuthSessions();
      if (sessions.length === 0) {
        console.log('No active SlopMiles sessions.');
        return;
      }
      console.log(`Active SlopMiles sessions (${sessions.length}):\n`);
      for (const s of sessions) {
        console.log(`- ${s.label} (id=${s.id})`);
        const expiryLabel = s.expiresAt.startsWith('9999-') ? 'Never' : s.expiresAt.slice(0, 10);
        console.log(
          `  Created: ${s.createdAt.slice(0, 16).replace('T', ' ')} UTC | Last seen: ${s.lastSeenAt.slice(0, 16).replace('T', ' ')} UTC | Expires: ${expiryLabel}`
        );
      }
      return;
    }

    if (args.revokeAll) {
      const count = revokeAllAuthSessions();
      console.log(`Revoked ${count} active ${count === 1 ? 'session' : 'sessions'}.`);
      return;
    }

    const ttlMinutes = args.ttl !== undefined ? Number(args.ttl) : 15;
    if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0) {
      console.error('Error: --ttl must be a positive number of minutes.');
      process.exitCode = 1;
      return;
    }

    const { code, expiresAt } = createAuthLoginCode({
      ttlMinutes,
      label: args.label,
    });

    const isDocker = fs.existsSync('/.dockerenv');
    const isProd = process.env.NODE_ENV === 'production' || isDocker;
    const apiPort = Number(process.env.HOST_PORT || process.env.PORT || 3001);
    const defaultPort = isProd ? apiPort : Number(process.env.VITE_PORT || 5173);
    const portSuffix = defaultPort === 80 ? '' : `:${defaultPort}`;
    const apiPortSuffix = apiPort === 80 ? '' : `:${apiPort}`;

    const configuredBase = args.url
      ? formatBaseUrl(args.url)
      : process.env.APP_URL?.trim()
        ? formatBaseUrl(process.env.APP_URL)
        : null;

    const queryPath = `/auth/login?code=${encodeURIComponent(code)}`;
    const lanIp = !isDocker ? detectLanIpv4() : null;
    const localUrl = `http://localhost${portSuffix}${queryPath}`;
    const primaryUrl = configuredBase
      ? `${configuredBase}${queryPath}`
      : lanIp
        ? `http://${lanIp}${portSuffix}${queryPath}`
        : localUrl;

    // Mobile apps talk directly to the API port (in dev mode, Vite only binds localhost:5173).
    const mobileBaseUrl = configuredBase
      ? configuredBase
      : lanIp
        ? `http://${lanIp}${apiPortSuffix}`
        : null;
    // An unusable base URL (e.g. `--url ftp://host`) falls back to the manual-code hint rather
    // than throwing after the login code has already been created.
    const normalizedMobileBase = mobileBaseUrl ? normalizeServerBaseUrl(mobileBaseUrl) : null;
    const mobilePairingUri =
      normalizedMobileBase && !isLoopbackServerUrl(normalizedMobileBase)
        ? buildMobilePairingUri({ serverUrl: normalizedMobileBase, code })
        : null;

    console.log('');
    console.log(
      `SlopMiles One-Time Login Link (single-use, expires in ${Math.round(ttlMinutes)} min)`
    );
    console.log('');
    console.log(`  Login URL:    ${primaryUrl}`);
    if (primaryUrl !== localUrl) {
      console.log(`  Local URL:    ${localUrl}`);
    }
    console.log(`  Manual Code:  ${code}`);
    console.log(`  Expires At:   ${expiresAt}`);
    console.log('');
    if (mobilePairingUri) {
      console.log(`  Mobile Pair:  ${mobilePairingUri}`);
      if (!args.noQr) {
        console.log('');
        console.log('  Scan with the SlopMiles mobile app (or your phone camera):');
        console.log('');
        const useAnsiWhiteBg = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
        try {
          console.log(
            renderQrTerminal(encodeQrCode(mobilePairingUri), {
              margin: 2,
              indent: '  ',
              useAnsiWhiteBg,
            })
          );
        } catch {
          console.log('  (The pairing link is too long to show as a QR code; use the link above.)');
        }
      }
    } else {
      if (configuredBase && !normalizeServerBaseUrl(configuredBase)) {
        console.log(
          `  Note:         "${configuredBase}" is not an http:// or https:// address, so no mobile QR code was made.`
        );
      }
      console.log(
        '  Mobile app:   enter your server URL and the Manual Code to pair (see MOBILE_API.md).'
      );
    }
    if (isDocker && !configuredBase) {
      console.log('');
      console.log(
        `  Tip: Replace "localhost" with your server's IP/hostname, or set APP_URL in .env`
      );
      console.log(
        `       (e.g. APP_URL=http://192.168.1.50${apiPortSuffix}) or pass --url for a scannable mobile QR code.`
      );
    }
    console.log('');
  } finally {
    closeDb();
  }
}

main();
