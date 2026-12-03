/**
 * Built-in Strava MCP Server (stdio transport)
 *
 * Exposes Strava activities via Model Context Protocol so StridePulse
 * (or any MCP host like Claude/Antigravity) can query your Strava runs via MCP.
 *
 * Run standalone: npm run mcp:strava
 */
import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { fetchStravaRunsViaApi } from '../server/services/strava.js';
import { getDemoRuns } from '../server/services/demoData.js';
import { getStravaTokens } from '../server/db.js';

const server = new McpServer({
  name: 'stridepulse-strava-mcp',
  version: '1.0.0',
});

server.tool(
  'get_recent_runs',
  'Fetch recent running activities from Strava (or demo dataset if Strava is not connected) within the specified lookback window.',
  {
    days: z
      .number()
      .int()
      .min(1)
      .max(90)
      .default(7)
      .describe('Number of past days to fetch runs for.'),
  },
  async ({ days }) => {
    const hasStrava = Boolean(getStravaTokens()?.refreshToken);
    const runs = hasStrava ? await fetchStravaRunsViaApi(days, 5) : getDemoRuns(days);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              source: hasStrava ? 'strava_api' : 'demo_fallback',
              lookbackDays: days,
              count: runs.length,
              runs,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[strava-mcp-server] Fatal error:', err);
  process.exit(1);
});
