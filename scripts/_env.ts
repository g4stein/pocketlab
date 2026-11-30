/**
 * Shared helpers for local scripts. Loads .env.local then .env (if present)
 * without overriding variables already set in the shell.
 *
 * Run scripts with the react-server condition so `import "server-only"` in
 * src/lib resolves to its no-op build outside Next:
 *   npx tsx --conditions=react-server scripts/<name>.ts
 */
import { existsSync } from "node:fs";
import path from "node:path";

for (const file of [".env.local", ".env"]) {
  const p = path.resolve(process.cwd(), file);
  if (existsSync(p)) process.loadEnvFile(p);
}

export function envOrNull(key: string): string | null {
  const v = process.env[key]?.trim();
  return v ? v : null;
}

export function requireEnv(key: string): string {
  const v = envOrNull(key);
  if (!v) {
    console.error(`Missing ${key}. Set it in .env.local (never commit it).`);
    process.exit(2);
  }
  return v;
}

export const hasFlag = (name: string) => process.argv.includes(`--${name}`);

export function argValue(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}

export function run(main: () => Promise<void>) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
