import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ClerkSeedConfig } from "./index.js";

// Presets: reviewed ClerkSeedConfig files that live in `presets/` at the repo
// root, so a team can commit "the users our app's local dev expects" once
// instead of every contributor inventing their own seed file.
//
// A name resolves next to the caller first (`$PWD/presets/<name>.json`) and then
// beside this module (`<package root>/presets/<name>.json`), which is the same
// directory whether the emulator runs from `src/` or the bundled `dist/`.
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** Every path `--preset <name>` would try, in order. */
export function presetCandidates(nameOrPath: string, cwd: string = process.cwd()): string[] {
  const looksLikePath = nameOrPath.endsWith(".json") || /[\\/]/.test(nameOrPath);
  if (looksLikePath) {
    return [isAbsolute(nameOrPath) ? nameOrPath : resolve(cwd, nameOrPath)];
  }
  // Running from the repo root makes both candidates the same path; report one.
  return [...new Set([join(cwd, "presets", `${nameOrPath}.json`), join(packageRoot, "presets", `${nameOrPath}.json`)])];
}

/** Absolute path of a preset, or null when no candidate exists. */
export function presetPath(nameOrPath: string, cwd: string = process.cwd()): string | null {
  return presetCandidates(nameOrPath, cwd).find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * Reads a preset by name (`theintrodb`) or by path (`./presets/theintrodb.json`).
 * Throws with the paths it tried, so a typo'd name says what it looked for.
 */
export function readPreset(nameOrPath: string, cwd: string = process.cwd()): { path: string; config: ClerkSeedConfig } {
  const path = presetPath(nameOrPath, cwd);
  if (!path) {
    throw new Error(
      `No preset "${nameOrPath}" found. Looked in:\n  ${presetCandidates(nameOrPath, cwd).join("\n  ")}`,
    );
  }
  return { path, config: JSON.parse(readFileSync(path, "utf8")) as ClerkSeedConfig };
}
