import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getMcpConfig } from '../db.js';
import type { StravaRun } from '../../shared/types.js';
import { normalizeStravaActivity } from './strava.js';

const CANDIDATE_ACTIVITY_TOOLS = [
  'get_recent_runs',
  'get-recent-activities',
  'get_recent_activities',
  'get_athlete_activities',
  'list_activities',
  'strava_get_activities',
];

async function connectMcpClient() {
  const cfg = getMcpConfig();
  const client = new Client(
    { name: 'stridepulse-web', version: '1.0.0' },
    { capabilities: {} }
  );

  if (cfg.transport === 'http') {
    if (!cfg.url) {
      throw new Error('MCP HTTP URL is empty. Set it in Settings → Connections.');
    }
    const transport = new StreamableHTTPClientTransport(new URL(cfg.url));
    await client.connect(transport);
    return { client, close: () => client.close() };
  }

  if (!cfg.command) {
    throw new Error('MCP stdio command is empty. Set it in Settings → Connections.');
  }

  const transport = new StdioClientTransport({
    command: cfg.command,
    args: cfg.args,
    env: Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    ),
  });
  await client.connect(transport);
  return { client, close: () => client.close() };
}

export async function listStravaMcpTools(): Promise<
  Array<{ name: string; description?: string }>
> {
  const { client, close } = await connectMcpClient();
  try {
    const result = await client.listTools();
    return result.tools.map((t) => ({
      name: t.name,
      description: t.description,
    }));
  } finally {
    await close().catch(() => undefined);
  }
}

function tryExtractActivitiesArray(rawResult: unknown): unknown[] {
  if (Array.isArray(rawResult)) return rawResult;
  if (rawResult && typeof rawResult === 'object') {
    const obj = rawResult as Record<string, unknown>;
    if (Array.isArray(obj.runs)) return obj.runs;
    if (Array.isArray(obj.activities)) return obj.activities;
    if (Array.isArray(obj.data)) return obj.data;
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        if (block && typeof block === 'object' && 'text' in block) {
          const text = String((block as { text: unknown }).text);
          try {
            const parsed = JSON.parse(text);
            const extracted = tryExtractActivitiesArray(parsed);
            if (extracted.length > 0) return extracted;
          } catch {
            // ignore non-JSON text blocks
          }
        }
      }
    }
  }
  return [];
}

function coerceUnknownActivity(item: unknown, idx: number): StravaRun | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;

  // Already normalized StravaRun shape
  if (typeof obj.distanceMeters === 'number' && typeof obj.startDate === 'string') {
    return {
      ...(obj as unknown as StravaRun),
      source: 'strava_mcp',
    };
  }

  // Raw Strava API v3 shape returned by MCP servers
  if (typeof obj.distance === 'number' || typeof obj.moving_time === 'number') {
    return normalizeStravaActivity(
      {
        id: (obj.id as string | number) ?? `mcp-${idx}`,
        name: String(obj.name ?? 'MCP Run'),
        type: obj.type ? String(obj.type) : undefined,
        sport_type: obj.sport_type ? String(obj.sport_type) : undefined,
        start_date: String(obj.start_date ?? obj.start_date_local ?? new Date().toISOString()),
        distance: Number(obj.distance ?? 0),
        moving_time: Number(obj.moving_time ?? 0),
        elapsed_time: Number(obj.elapsed_time ?? obj.moving_time ?? 0),
        total_elevation_gain: Number(obj.total_elevation_gain ?? 0),
        average_speed: Number(obj.average_speed ?? 0),
        max_speed: obj.max_speed !== undefined ? Number(obj.max_speed) : undefined,
        average_heartrate:
          obj.average_heartrate !== undefined ? Number(obj.average_heartrate) : undefined,
        max_heartrate: obj.max_heartrate !== undefined ? Number(obj.max_heartrate) : undefined,
        average_cadence:
          obj.average_cadence !== undefined ? Number(obj.average_cadence) : undefined,
        suffer_score: obj.suffer_score !== undefined ? Number(obj.suffer_score) : undefined,
        description: obj.description ? String(obj.description) : undefined,
      },
      'strava_mcp'
    );
  }

  return null;
}

export async function fetchStravaRunsViaMcp(lookbackDays = 7): Promise<StravaRun[]> {
  const cfg = getMcpConfig();
  const { client, close } = await connectMcpClient();

  try {
    const listed = await client.listTools();
    const availableNames = listed.tools.map((t) => t.name);

    const chosenTool =
      (cfg.toolNameOverride && availableNames.includes(cfg.toolNameOverride)
        ? cfg.toolNameOverride
        : null) ||
      CANDIDATE_ACTIVITY_TOOLS.find((name) => availableNames.includes(name)) ||
      availableNames.find((name) => /activit|run/i.test(name));

    if (!chosenTool) {
      throw new Error(
        `No Strava activities tool found on MCP server. Available tools: ${availableNames.join(', ') || '(none)'}`
      );
    }

    const toolMeta = listed.tools.find((t) => t.name === chosenTool);
    const props = (toolMeta?.inputSchema as { properties?: Record<string, unknown> } | undefined)
      ?.properties;

    const args: Record<string, unknown> = {};
    const afterEpoch = Math.floor((Date.now() - lookbackDays * 86400_000) / 1000);
    if (props) {
      if ('days' in props) args.days = lookbackDays;
      if ('lookbackDays' in props) args.lookbackDays = lookbackDays;
      if ('after' in props) args.after = afterEpoch;
      if ('perPage' in props) args.perPage = 50;
      if ('per_page' in props) args.per_page = 50;
      if ('limit' in props) args.limit = 50;
    }

    const result = await client.callTool({ name: chosenTool, arguments: args });
    const rawItems = tryExtractActivitiesArray(result);
    const cutoff = Date.now() - lookbackDays * 86400_000;

    return rawItems
      .map((item, idx) => coerceUnknownActivity(item, idx))
      .filter((r): r is StravaRun => r !== null)
      .filter((r) => r.sportType.toLowerCase().includes('run'))
      .filter((r) => new Date(r.startDate).getTime() >= cutoff)
      .sort((a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime());
  } finally {
    await close().catch(() => undefined);
  }
}
