import process from "node:process";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
}

export interface ShippageMcpOperations {
  publishPage(input: PublishPageInput): Promise<unknown>;
  uploadAsset(input: UploadAssetInput): Promise<unknown>;
  listPages(): Promise<unknown>;
  updatePage(input: UpdatePageInput): Promise<unknown>;
  deletePage(input: DeletePageInput): Promise<unknown>;
}

export interface PublishPageInput {
  targetPath: string;
  title?: string;
  description?: string;
  slug?: string;
  domain?: string;
  visibility?: "public" | "unlisted" | "private";
  uploadAssets?: boolean;
}

export interface UploadAssetInput {
  filePath: string;
}

export interface UpdatePageInput {
  shareId: string;
  visibility?: "public" | "unlisted" | "private";
  privateToken?: boolean;
  domain?: string;
  slug?: string;
}

export interface DeletePageInput {
  shareId: string;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
    additionalProperties: boolean;
  };
}

type JsonSchemaProperty = {
  type: string;
  description?: string;
  enum?: string[];
};

const visibilityProperty = {
  type: "string",
  enum: ["public", "unlisted", "private"],
  description: "Use public for indexable pages, unlisted for share links, private for authenticated/private-token sharing.",
};

export const MCP_TOOLS: McpTool[] = [
  {
    name: "publish_page",
    description: "Publish a browser-ready HTML/Markdown/text/ZIP file or a static folder with index.html to Shippage and return the live URL.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["targetPath"],
      properties: {
        targetPath: {
          type: "string",
          description: "Absolute or current-working-directory relative file/folder path. Folders must include index.html.",
        },
        title: { type: "string", description: "Optional page title." },
        description: { type: "string", description: "Optional SEO/meta description." },
        slug: { type: "string", description: "Optional custom path on shippage.app or the selected custom domain." },
        domain: { type: "string", description: "Optional verified custom domain." },
        visibility: visibilityProperty,
        uploadAssets: {
          type: "boolean",
          description: "For a local HTML file, upload local src/href assets first and rewrite URLs before publishing.",
        },
      },
    },
  },
  {
    name: "upload_asset",
    description: "Upload one image, video, font, script, stylesheet, or binary asset and return its public URL.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["filePath"],
      properties: {
        filePath: { type: "string", description: "Absolute or current-working-directory relative asset path." },
      },
    },
  },
  {
    name: "list_pages",
    description: "List pages owned by the configured Shippage token.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "update_page",
    description: "Update a Shippage page's visibility, private token, custom domain, or slug.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["shareId"],
      properties: {
        shareId: { type: "string", description: "Page share id." },
        visibility: visibilityProperty,
        privateToken: { type: "boolean", description: "Generate or refresh a private access token." },
        domain: { type: "string", description: "Verified custom domain to attach." },
        slug: { type: "string", description: "Custom path slug." },
      },
    },
  },
  {
    name: "delete_page",
    description: "Delete a Shippage page owned by the configured token.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["shareId"],
      properties: {
        shareId: { type: "string", description: "Page share id." },
      },
    },
  },
];

export async function handleMcpRequest(
  request: JsonRpcRequest,
  operations: ShippageMcpOperations,
): Promise<JsonRpcResponse | null> {
  if (request.id === undefined && request.method.startsWith("notifications/")) {
    return null;
  }

  try {
    switch (request.method) {
      case "initialize":
        return success(request, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "shippage", version: "0.5.0" },
        });
      case "tools/list":
        return success(request, { tools: MCP_TOOLS });
      case "tools/call":
        return success(request, await callTool(request.params, operations));
      default:
        return failure(request, -32601, `Method not found: ${request.method}`);
    }
  } catch (error) {
    return failure(request, -32603, error instanceof Error ? error.message : "MCP request failed.");
  }
}

export async function startStdioMcpServer(operations: ShippageMcpOperations) {
  const reader = new McpMessageReader(async (message) => {
    const response = await handleMcpRequest(message, operations);
    if (response) {
      writeMcpMessage(response);
    }
  });

  process.stdin.on("data", (chunk) => reader.push(chunk));
  process.stdin.resume();
}

async function callTool(params: unknown, operations: ShippageMcpOperations) {
  const toolCall = objectParam(params);
  const name = stringParam(toolCall.name, "name");
  const args = objectParam(toolCall.arguments ?? {});

  let result: unknown;
  if (name === "publish_page") result = await operations.publishPage(publishPageInput(args));
  else if (name === "upload_asset") result = await operations.uploadAsset(uploadAssetInput(args));
  else if (name === "list_pages") result = await operations.listPages();
  else if (name === "update_page") result = await operations.updatePage(updatePageInput(args));
  else if (name === "delete_page") result = await operations.deletePage(deletePageInput(args));
  else throw new Error(`Unknown Shippage MCP tool: ${name}`);

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  };
}

function publishPageInput(value: Record<string, unknown>): PublishPageInput {
  return {
    targetPath: stringParam(value.targetPath, "targetPath"),
    ...optionalString(value, "title"),
    ...optionalString(value, "description"),
    ...optionalString(value, "slug"),
    ...optionalString(value, "domain"),
    ...optionalVisibility(value.visibility),
    ...(typeof value.uploadAssets === "boolean" ? { uploadAssets: value.uploadAssets } : {}),
  };
}

function uploadAssetInput(value: Record<string, unknown>): UploadAssetInput {
  return { filePath: stringParam(value.filePath, "filePath") };
}

function updatePageInput(value: Record<string, unknown>): UpdatePageInput {
  return {
    shareId: stringParam(value.shareId, "shareId"),
    ...optionalVisibility(value.visibility),
    ...optionalString(value, "domain"),
    ...optionalString(value, "slug"),
    ...(typeof value.privateToken === "boolean" ? { privateToken: value.privateToken } : {}),
  };
}

function deletePageInput(value: Record<string, unknown>): DeletePageInput {
  return { shareId: stringParam(value.shareId, "shareId") };
}

function objectParam(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected object params.");
  }
  return value as Record<string, unknown>;
}

function stringParam(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Expected string parameter: ${name}`);
  }
  return value;
}

function optionalString(value: Record<string, unknown>, key: string): Record<string, string> {
  return typeof value[key] === "string" && value[key].trim() ? { [key]: value[key] as string } : {};
}

function optionalVisibility(value: unknown): Pick<PublishPageInput, "visibility"> {
  if (value === undefined) return {};
  if (value === "public" || value === "unlisted" || value === "private") return { visibility: value };
  throw new Error("visibility must be public, unlisted, or private.");
}

function success(request: JsonRpcRequest, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: request.id ?? null, result };
}

function failure(request: JsonRpcRequest, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id: request.id ?? null, error: { code, message } };
}

class McpMessageReader {
  private buffer = Buffer.alloc(0);

  constructor(private onMessage: (message: JsonRpcRequest) => void | Promise<void>) {}

  push(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    void this.drain();
  }

  private async drain() {
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      const header = this.buffer.slice(0, headerEnd).toString("utf8");
      const match = header.match(/content-length:\s*(\d+)/i);
      if (!match) {
        this.buffer = Buffer.alloc(0);
        throw new Error("Missing MCP Content-Length header.");
      }

      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + length;
      if (this.buffer.byteLength < bodyEnd) return;

      const body = this.buffer.slice(bodyStart, bodyEnd).toString("utf8");
      this.buffer = this.buffer.slice(bodyEnd);
      await this.onMessage(JSON.parse(body) as JsonRpcRequest);
    }
  }
}

function writeMcpMessage(message: JsonRpcResponse) {
  const body = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}
