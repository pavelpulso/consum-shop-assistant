import { readFile, writeFile } from 'node:fs/promises';
import { DEFAULT_RULES, normalize, type Rules } from './match.ts';
import { log } from './log.ts';

export const PREFS_FILE = process.env.CONSUM_PREFS ?? 'preferences.json';

export interface Preferences {
  zip_code?: string;
  budget?: number;
  rules?: Partial<Rules>;
  meal_planning?: Record<string, unknown>;
}

export async function loadPreferences(): Promise<Preferences> {
  try {
    return JSON.parse(await readFile(PREFS_FILE, 'utf8')) as Preferences;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${PREFS_FILE}: ${(e as Error).message}`);
    log.debug(`${PREFS_FILE} not found, using defaults`);
    return {};
  }
}

export function rulesOf(prefs: Preferences): Rules {
  return { ...DEFAULT_RULES, ...prefs.rules, pins: { ...prefs.rules?.pins }, history: { ...prefs.rules?.history } };
}

export async function pin(query: string, code: string): Promise<void> {
  const prefs = await loadPreferences();
  prefs.rules = { ...prefs.rules, pins: { ...prefs.rules?.pins, [normalize(query).trim().replace(/\s+/g, ' ')]: code } };
  await writeFile(PREFS_FILE, JSON.stringify(prefs, null, 2) + '\n');
  log.info(`Pinned "${query}" -> ${code} in ${PREFS_FILE}`);
}

export async function mergeHistory(pins: Record<string, string>, history: Record<string, string>): Promise<{ added: number; kept: number }> {
  const prefs = await loadPreferences();
  const existing = prefs.rules?.pins ?? {};
  const fresh = Object.fromEntries(Object.entries(pins).filter(([q]) => !(q in existing)));
  prefs.rules = {
    ...prefs.rules,
    pins: { ...fresh, ...existing },
    history: { ...prefs.rules?.history, ...history },
  };
  await writeFile(PREFS_FILE, JSON.stringify(prefs, null, 2) + '\n');
  return { added: Object.keys(fresh).length, kept: Object.keys(pins).length - Object.keys(fresh).length };
}
