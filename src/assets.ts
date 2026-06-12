import fs from "node:fs/promises";
import path from "node:path";

export interface RewrittenAsset {
  originalUrl: string;
  filePath: string;
  uploadedUrl: string;
}

export interface RewriteResult {
  html: string;
  assets: RewrittenAsset[];
}

type UploadLocalAsset = (filePath: string) => Promise<string>;

const ATTRIBUTE_URL_PATTERN = /\b(src|href)=("([^"]*)"|'([^']*)'|([^\s>]+))/gi;

export function shouldRewriteAssetUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return false;
  if (/^(?:[a-z][a-z0-9+.-]*:)/i.test(trimmed)) return false;
  return true;
}

export async function rewriteLocalAssetReferences(
  html: string,
  htmlFilePath: string,
  uploadLocalAsset: UploadLocalAsset,
): Promise<RewriteResult> {
  const htmlDir = path.dirname(htmlFilePath);
  const uploads = new Map<string, Promise<string>>();
  const matches = Array.from(html.matchAll(ATTRIBUTE_URL_PATTERN));
  const replacements: Array<{ start: number; end: number; value: string }> = [];
  const assets: RewrittenAsset[] = [];

  for (const match of matches) {
    const rawUrl = match[3] ?? match[4] ?? match[5] ?? "";
    if (!shouldRewriteAssetUrl(rawUrl)) continue;

    const cleanUrl = rawUrl.split(/[?#]/, 1)[0] ?? "";
    if (!cleanUrl) continue;

    const filePath = path.resolve(htmlDir, cleanUrl.replace(/^\/+/, ""));
    const stats = await fs.stat(filePath).catch(() => null);
    if (!stats?.isFile()) {
      throw new Error(`Local asset not found: ${rawUrl}`);
    }

    let upload = uploads.get(filePath);
    if (!upload) {
      upload = uploadLocalAsset(filePath);
      uploads.set(filePath, upload);
    }

    const uploadedUrl = await upload;
    const suffix = rawUrl.slice(cleanUrl.length);
    const replacement = `${uploadedUrl}${suffix}`;
    const valueStart = (match.index ?? 0) + match[0].lastIndexOf(rawUrl);
    replacements.push({ start: valueStart, end: valueStart + rawUrl.length, value: replacement });
    assets.push({ originalUrl: rawUrl, filePath, uploadedUrl });
  }

  return {
    html: applyReplacements(html, replacements),
    assets,
  };
}

function applyReplacements(input: string, replacements: Array<{ start: number; end: number; value: string }>): string {
  let output = input;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    output = `${output.slice(0, replacement.start)}${replacement.value}${output.slice(replacement.end)}`;
  }
  return output;
}

export function contentTypeForAsset(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".avif":
      return "image/avif";
    case ".ico":
      return "image/x-icon";
    case ".pdf":
      return "application/pdf";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".ttf":
      return "font/ttf";
    case ".otf":
      return "font/otf";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}
