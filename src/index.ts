#!/usr/bin/env node
import "dotenv/config";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import chalk from "chalk";
import { zipSync } from "fflate";
import { globby } from "globby";
import { contentTypeForAsset, rewriteLocalAssetReferences } from "./assets";
import { CliConfig, readCliConfig, writeCliConfig } from "./config";
import { startStdioMcpServer } from "./mcp";

const program = new Command();
const DEFAULT_API_URL = "https://shippage.app";
let storedConfig: CliConfig = {};

interface PublishOptions {
  title?: string;
  description?: string;
  slug?: string;
  domain?: string;
  visibility?: "public" | "unlisted" | "private";
  uploadAssets?: boolean;
}

const MAX_FOLDER_FILES = 250;
const MAX_FOLDER_BYTES = 30 * 1024 * 1024;

function apiUrl(): string {
  return (process.env.SHIPPAGE_API_URL || storedConfig.apiUrl || DEFAULT_API_URL).replace(/\/$/, "");
}

function apiToken(): string | undefined {
  return process.env.SHIPPAGE_TOKEN || storedConfig.token;
}

async function requestJson<T>(endpoint: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (apiToken()) headers.set("Authorization", `Bearer ${apiToken()}`);

  const response = await fetch(`${apiUrl()}${endpoint}`, {
    ...init,
    headers,
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : {};

  if (!response.ok) {
    throw new Error(payload.error || `Request failed with ${response.status}`);
  }

  return payload as T;
}

async function publishTarget(targetPath: string, options: PublishOptions) {
  const absolute = path.resolve(targetPath);
  const stats = await fs.stat(absolute);
  if (stats.isDirectory()) {
    if (options.uploadAssets) {
      return publishHtmlWithUploadedAssets(path.join(absolute, "index.html"), options);
    }
    return publishFolder(absolute, options);
  }

  if (options.uploadAssets) {
    return publishHtmlWithUploadedAssets(absolute, options);
  }

  return publishFile(absolute, options);
}

async function publishFile(filePath: string, options: PublishOptions) {
  const buffer = await fs.readFile(filePath);
  return publishFileBuffer(filePath, buffer, options);
}

async function publishFileBuffer(filePath: string, buffer: Buffer | Uint8Array, options: PublishOptions) {
  const form = new FormData();
  const type = contentTypeForFile(filePath);

  form.set("file", new Blob([arrayBufferPart(buffer)], { type }), path.basename(filePath));
  if (options.title) form.set("title", options.title);
  if (options.description) form.set("description", options.description);
  if (options.slug) form.set("slug", options.slug);
  if (options.domain) form.set("domain", options.domain);
  if (options.visibility) form.set("visibility", options.visibility);

  return requestJson<{ shareUrl: string; customUrl?: string | null; shareId: string; title: string }>("/api/upload", {
    method: "POST",
    body: form,
  });
}

async function publishHtmlWithUploadedAssets(filePath: string, options: PublishOptions) {
  if (!apiToken()) {
    throw new Error("Run shippage login before using --upload-assets.");
  }

  if (!/\.html?$/i.test(filePath)) {
    throw new Error("--upload-assets requires an HTML file or a folder with index.html.");
  }

  const html = await fs.readFile(filePath, "utf8");
  const rewritten = await rewriteLocalAssetReferences(html, filePath, uploadAssetFile);
  for (const asset of rewritten.assets) {
    console.log(`${chalk.dim("Uploaded asset")} ${path.relative(path.dirname(filePath), asset.filePath)} -> ${asset.uploadedUrl}`);
  }

  return publishFileBuffer(filePath, new TextEncoder().encode(rewritten.html), options);
}

async function publishFolder(folderPath: string, options: PublishOptions) {
  const files = await globby(["**/*"], {
    cwd: folderPath,
    onlyFiles: true,
    dot: false,
    ignore: ["node_modules/**", ".git/**", ".DS_Store"],
  });

  if (!files.includes("index.html")) {
    throw new Error("Folder publishing requires an index.html file at the folder root.");
  }
  if (files.length > MAX_FOLDER_FILES) {
    throw new Error(`Folder has too many files. Current limit is ${MAX_FOLDER_FILES}.`);
  }

  const zippable: Record<string, Uint8Array> = {};
  let totalBytes = 0;
  for (const file of files) {
    const buffer = await fs.readFile(path.join(folderPath, file));
    totalBytes += buffer.byteLength;
    if (totalBytes > MAX_FOLDER_BYTES) {
      throw new Error("Folder is too large. Current uncompressed limit is 30MB.");
    }
    zippable[file] = new Uint8Array(buffer);
  }

  const zipped = zipSync(zippable, { level: 6 });
  const form = new FormData();
  form.set("file", new Blob([arrayBufferPart(zipped)], { type: "application/zip" }), `${path.basename(folderPath)}.zip`);
  if (options.title) form.set("title", options.title);
  if (options.description) form.set("description", options.description);
  if (options.slug) form.set("slug", options.slug);
  if (options.domain) form.set("domain", options.domain);
  if (options.visibility) form.set("visibility", options.visibility);

  return requestJson<{ shareUrl: string; customUrl?: string | null; shareId: string; title: string }>("/api/upload", {
    method: "POST",
    body: form,
  });
}

function contentTypeForFile(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".md" || extension === ".mdx") return "text/markdown";
  if (extension === ".txt") return "text/plain";
  if (extension === ".zip") return "application/zip";
  return "text/html";
}

function arrayBufferPart(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function uploadAssetFile(filePath: string) {
  if (!apiToken()) {
    throw new Error("Run shippage login before uploading assets.");
  }

  const buffer = await fs.readFile(filePath);
  const form = new FormData();
  form.set("file", new Blob([arrayBufferPart(buffer)], { type: contentTypeForAsset(filePath) }), path.basename(filePath));

  const payload = await requestJson<{ url: string }>("/api/assets", {
    method: "POST",
    body: form,
  });

  return payload.url;
}

program
  .name("shippage")
  .description("CLI for Shippage fast HTML publishing")
  .version("0.5.0");

program
  .command("login")
  .description("Open a browser and save a long-lived Shippage login")
  .option("--token <token>", "Shippage API key")
  .option("--api-url <url>", "Shippage API URL")
  .option("--no-open", "Do not open the browser automatically")
  .action(async (options: { token?: string; apiUrl?: string; open: boolean }) => {
    const loginApiUrl = (options.apiUrl || apiUrl()).replace(/\/$/, "");

    if (options.token) {
      const configPath = await writeCliConfig({ apiUrl: loginApiUrl, token: options.token });
      console.log(chalk.green(`Saved Shippage credentials to ${configPath}`));
      return;
    }

    const response = await fetch(`${loginApiUrl}/api/cli-auth/device`, { method: "POST" });
    const request = await response.json() as {
      deviceCode?: string;
      userCode?: string;
      verificationUrl?: string;
      expiresAt?: string;
      interval?: number;
      error?: string;
    };
    if (!response.ok || !request.deviceCode || !request.userCode || !request.verificationUrl || !request.expiresAt) {
      throw new Error(request.error || "Unable to start browser login.");
    }

    console.log(`Open: ${request.verificationUrl}`);
    console.log(`Confirm code: ${chalk.bold(request.userCode)}`);
    if (options.open) {
      try {
        await openBrowser(request.verificationUrl);
        console.log(chalk.dim("Opened your browser. Waiting for authorization..."));
      } catch {
        console.log(chalk.yellow("Could not open a browser automatically. Open the URL above."));
      }
    } else {
      console.log(chalk.dim("Waiting for authorization..."));
    }

    const interval = Math.max(1, request.interval || 2) * 1000;
    const expiresAt = new Date(request.expiresAt).getTime();
    while (Date.now() < expiresAt) {
      await sleep(interval);
      const pollResponse = await fetch(`${loginApiUrl}/api/cli-auth/device?device_code=${encodeURIComponent(request.deviceCode)}`);
      const poll = await pollResponse.json() as { status?: string; token?: string; apiUrl?: string; error?: string };
      if (pollResponse.status === 202 || poll.status === "pending") continue;
      if (!pollResponse.ok || !poll.token) {
        throw new Error(poll.error || "Browser login failed.");
      }

      const configPath = await writeCliConfig({ apiUrl: poll.apiUrl || loginApiUrl, token: poll.token });
      console.log(chalk.green(`Logged in. Credentials saved to ${configPath}`));
      return;
    }

    throw new Error("Browser login expired. Run shippage login again.");
  });

program
  .command("publish")
  .argument("<target>", "HTML, Markdown, text, ZIP file, or folder with index.html")
  .option("--title <title>", "Page title")
  .option("--description <description>", "Page meta description")
  .option("--slug <slug>", "Custom path slug")
  .option("--domain <domain>", "Verified custom domain")
  .option("--visibility <visibility>", "public, unlisted, or private", "unlisted")
  .option("--upload-assets", "Upload local HTML assets first and rewrite src/href URLs before publishing")
  .action(async (target: string, options: PublishOptions) => {
    const result = await publishTarget(target, options);
    console.log(chalk.green("Published"));
    console.log(`${result.title}: ${result.shareUrl}`);
    if (result.customUrl) {
      console.log(`Custom URL: ${result.customUrl}`);
    }
  });

const asset = program.command("asset").description("Upload standalone assets");

asset
  .command("upload")
  .argument("<files...>", "Image, video, font, script, stylesheet, or other asset files")
  .action(async (files: string[]) => {
    for (const file of files) {
      const absolute = path.resolve(file);
      const stats = await fs.stat(absolute);
      if (!stats.isFile()) {
        throw new Error(`Asset is not a file: ${file}`);
      }
      const url = await uploadAssetFile(absolute);
      console.log(`${file}\t${url}`);
    }
  });

program
  .command("bulk")
  .argument("<pattern>", "Glob pattern, for example out/**/*.html")
  .option("--visibility <visibility>", "public, unlisted, or private", "unlisted")
  .action(async (pattern: string, options: PublishOptions) => {
    const files = await globby(pattern, { onlyFiles: true });
    if (!files.length) {
      console.log(chalk.yellow("No files matched."));
      return;
    }

    for (const file of files) {
      const result = await publishFile(file, {
        ...options,
        title: path.basename(file, path.extname(file)),
      });
      console.log(`${chalk.green("Published")} ${file} -> ${result.shareUrl}`);
    }
  });

program
  .command("list")
  .description("List pages owned by the current token")
  .action(async () => {
    const payload = await requestJson<{ pages: Array<{ title: string; share_id: string; visibility: string; noindex: boolean; canonical_path: string }> }>("/api/pages");
    for (const page of payload.pages) {
      console.log(`${page.share_id}\t${page.visibility}\t${page.noindex ? "noindex" : "index"}\t${page.canonical_path}\t${page.title}`);
    }
  });

program
  .command("share")
  .argument("<shareId>", "Page share id")
  .option("--visibility <visibility>", "public, unlisted, or private")
  .option("--private-token", "Generate a private token")
  .option("--domain <domain>", "Attach to a verified custom domain")
  .option("--slug <slug>", "Custom path slug on the domain")
  .action(async (shareId: string, options: { visibility?: string; privateToken?: boolean; domain?: string; slug?: string }) => {
    const payload = await requestJson<{ page: unknown }>(`/api/pages/${shareId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        visibility: options.visibility,
        privateToken: options.privateToken,
        domain: options.domain,
        slug: options.slug,
      }),
    });
    console.log(JSON.stringify(payload.page, null, 2));
  });

program
  .command("delete")
  .argument("<shareId>", "Page share id")
  .action(async (shareId: string) => {
    await requestJson(`/api/pages/${shareId}`, { method: "DELETE" });
    console.log(chalk.green(`Deleted ${shareId}`));
  });

program
  .command("mcp")
  .description("Run the Shippage MCP server over stdio for AI agents")
  .action(async () => {
    await startStdioMcpServer({
      publishPage: (input) => publishTarget(input.targetPath, {
        title: input.title,
        description: input.description,
        slug: input.slug,
        domain: input.domain,
        visibility: input.visibility,
        uploadAssets: input.uploadAssets,
      }),
      uploadAsset: async (input) => ({ url: await uploadAssetFile(path.resolve(input.filePath)) }),
      listPages: () => requestJson<{ pages: Array<{ title: string; share_id: string; visibility: string; noindex: boolean; canonical_path: string }> }>("/api/pages"),
      updatePage: (input) => requestJson<{ page: unknown }>(`/api/pages/${input.shareId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          visibility: input.visibility,
          privateToken: input.privateToken,
          domain: input.domain,
          slug: input.slug,
        }),
      }),
      deletePage: async (input) => {
        await requestJson(`/api/pages/${input.shareId}`, { method: "DELETE" });
        return { ok: true };
      },
    });
  });

const domain = program.command("domain").description("Manage custom domains");

domain
  .command("add")
  .argument("<domain>", "Domain name")
  .action(async (domainName: string) => {
    const payload = await requestJson<{ domain: { domain: string; verification_token: string; status: string }; dns: { txt: { value: string }; cname: { target: string } } }>("/api/domains", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: domainName }),
    });
    console.log(chalk.green(`Added ${payload.domain.domain}`));
    console.log(`TXT record: ${payload.dns.txt.value}`);
    console.log(`CNAME target: ${payload.dns.cname.target}`);
  });

domain
  .command("list")
  .action(async () => {
    const payload = await requestJson<{ domains: Array<{ domain: string; status: string; verification_token: string }> }>("/api/domains");
    for (const item of payload.domains) {
      console.log(`${item.domain}\t${item.status}\t${item.verification_token}`);
    }
  });

domain
  .command("verify")
  .argument("<domain>", "Domain name")
  .action(async (domainName: string) => {
    const payload = await requestJson<{ domain: { domain: string; status: string }; routingReady: boolean; message: string; dns: { cname: { target: string } } }>("/api/domains/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: domainName }),
    });
    console.log(chalk.green(payload.message));
    console.log(`Status: ${payload.domain.status}`);
    if (!payload.routingReady) {
      console.log(`Add CNAME to: ${payload.dns.cname.target}`);
    }
  });

domain
  .command("remove")
  .argument("<domain>", "Domain name")
  .action(async (domainName: string) => {
    await requestJson("/api/domains", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: domainName }),
    });
    console.log(chalk.green(`Removed ${domainName}`));
  });

void bootstrap();

async function bootstrap() {
  try {
    storedConfig = await readCliConfig();
    await program.parseAsync();
  } catch (error) {
    console.error(chalk.red(error instanceof Error ? error.message : "Command failed"));
    process.exit(1);
  }
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function openBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
