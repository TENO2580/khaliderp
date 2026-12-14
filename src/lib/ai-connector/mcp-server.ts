import type { VerifiedConnectorContext } from './auth';
import {
  ConnectorPermissionError,
  executeConnectorTool,
  getPermittedTools,
} from './data-service';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: any;
  };
}

const SUPPORTED_PROTOCOLS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);

export async function handleMcpJsonRpc(
  payload: JsonRpcRequest,
  ctx: VerifiedConnectorContext,
  ipAddress?: string | null
): Promise<JsonRpcResponse | null> {
  const id = payload.id !== undefined ? payload.id : null;
  const method = payload.method || '';
  const params = payload.params && typeof payload.params === 'object' ? payload.params : {};

  // Notifications without an id do not expect a JSON-RPC response
  if (method.startsWith('notifications/') && payload.id === undefined) {
    return null;
  }

  switch (method) {
    case 'initialize': {
      const requestedVersion =
        typeof params.protocolVersion === 'string' && SUPPORTED_PROTOCOLS.has(params.protocolVersion)
          ? params.protocolVersion
          : '2025-06-18';

      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: { listChanged: true },
          },
          serverInfo: {
            name: 'tripidio-erp',
            title: 'Tripidio ERP Connector',
            version: '1.0.0',
          },
          instructions:
            'Connected to Tripidio ERP (Lakshmi Candles). Available tools strictly reflect the permissions enabled in Tripidio Settings.',
        },
      };
    }

    case 'ping': {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    case 'tools/list': {
      const tools = getPermittedTools(ctx.effectiveScopes).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          readOnlyHint: tool.requiredScope !== 'actions:write',
          destructiveHint: false,
          idempotentHint: tool.openapiMethod === 'get',
          openWorldHint: false,
        },
      }));

      return {
        jsonrpc: '2.0',
        id,
        result: { tools },
      };
    }

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};

      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: 'Missing params.name for tools/call',
          },
        };
      }

      try {
        const data = await executeConnectorTool(toolName, toolArgs, ctx, ipAddress);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(data, null, 2),
              },
            ],
            structuredContent: data,
          },
        };
      } catch (err: any) {
        const message =
          err instanceof ConnectorPermissionError
            ? err.message
            : err?.message || 'Tool execution error';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: message,
              },
            ],
          },
        };
      }
    }

    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: [] } };

    case 'resources/templates/list':
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };

    case 'prompts/list':
      return { jsonrpc: '2.0', id, result: { prompts: [] } };

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Method not found: ${method}`,
        },
      };
  }
}
