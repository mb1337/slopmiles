import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import { parseArgs as parseNodeArgs } from 'node:util';
import {
  closeDb,
  createAuthLoginCode,
  listAuthSessions,
  revokeAllAuthSessions,
} from './db.js';

function parseArgs(argv: string[]) {
  const { values } = parseNodeArgs({
    args: argv,
    strict: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      'list-sessions': { type: 'boolean', default: false },
      'revoke-all': { type: 'boolean', default: false },
      url: { type: 'string' },
      ttl: { type: 'string' },
      label: { type: 'string' },
    },
  });
  return {
    help: values.help === true,
    listSessions: values['list-sessions'] === true,
    revokeAll: values['revoke-all'] === true,
    url: typeof values.url === 'string' ? values.url : undefined,
    ttl: typeof values.ttl === 'string' ? values.ttl : undefined,
    label: typeof values.label === 'string' ? values.label : undefined,
  };
}

function detectLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      candidates.push(net.address);
    }
  }
  // Prefer typical home LAN ranges over Docker bridge (172.17-31.x.x)
  return (
    candidates.find((ip) => ip.startsWith('192.168.')) ??
    candidates.find((ip) => ip.startsWith('10.')) ??
    candidates[0] ??
    null
  );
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
  --url <url>        Base URL for the login link (overrides APP_URL)
  --ttl <minutes>    One-time code expiry in minutes (default: 15)
  --label <name>     Optional label for the created session (e.g. "iPhone")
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
    const defaultPort = isProd
      ? Number(process.env.HOST_PORT || process.env.PORT || 3001)
      : Number(process.env.VITE_PORT || 5173);
    const portSuffix = defaultPort === 80 ? '' : `:${defaultPort}`;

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
    console.log('  Mobile app:   enter your server URL and the Manual Code to pair (see MOBILE_API.md).');
    if (isDocker && !configuredBase) {
      console.log('');
      console.log(
        `  Tip: Replace "localhost" with your server's IP/hostname, or set APP_URL in .env`
      );
      console.log(`       (e.g. APP_URL=http://192.168.1.50${portSuffix}) or pass --url.`);
    }
    console.log('');
  } finally {
    closeDb();
  }
}

main();
