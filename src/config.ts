import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface CliConfig {
  apiUrl?: string;
  token?: string;
}

export function parseCliConfig(value: string): CliConfig {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return {
      ...(typeof parsed.apiUrl === "string" ? { apiUrl: parsed.apiUrl } : {}),
      ...(typeof parsed.token === "string" ? { token: parsed.token } : {}),
    };
  } catch {
    return {};
  }
}

export function mergeCliConfig(current: CliConfig, update: CliConfig): CliConfig {
  return { ...current, ...update };
}

export function cliConfigPath(): string {
  const root = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(root, "shippage", "config.json");
}

export async function readCliConfig(): Promise<CliConfig> {
  try {
    return parseCliConfig(await fs.readFile(cliConfigPath(), "utf8"));
  } catch {
    return {};
  }
}

export async function writeCliConfig(update: CliConfig): Promise<string> {
  const configPath = cliConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const config = mergeCliConfig(await readCliConfig(), update);
  await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(configPath, 0o600);
  return configPath;
}
