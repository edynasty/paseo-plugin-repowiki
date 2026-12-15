import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { isInsideDir } from "./workspace-registry";

export const SYSTEM_AGY_ACCOUNT_ID = "default";
export const AUTO_AGY_ACCOUNT_ID = "auto";
const FAKE_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";
const VALID_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_JSON_BYTES = 1024 * 1024;

export interface AntigravityAccountOption {
  id: string;
  kind: "system" | "profile";
  label: string;
  email: string;
  planName: string;
  status: string;
  usable: boolean;
  isDefault: boolean;
}

export interface AntigravityAccountsSnapshot {
  installed: boolean;
  defaultAccountId: string;
  resolvedDefaultAccountId: string;
  accounts: AntigravityAccountOption[];
}

interface RawAccountsFile {
  defaultAccountId?: unknown;
  systemLabel?: unknown;
  systemEmail?: unknown;
  systemHidden?: unknown;
  order?: unknown;
  accounts?: unknown;
}

interface RawProfileEntry {
  id?: unknown;
  label?: unknown;
  email?: unknown;
  unsafeDetail?: unknown;
}

interface RawStatusEntry {
  status?: unknown;
  quotaEmail?: unknown;
  plan?: { name?: unknown } | null;
}

export function getPaseoHomeDir(): string {
  const configured = process.env.PASEO_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), ".paseo");
}

export function getAntigravityAccountsDir(): string {
  return path.join(getPaseoHomeDir(), "plugin-data", "antigravity-accounts");
}

async function readSafeJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_JSON_BYTES) {
      return null;
    }
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

async function verifyProfileHomeDir(
  accountId: string,
): Promise<{ homeDir: string; cliDir: string } | null> {
  if (
    !VALID_ACCOUNT_ID_RE.test(accountId) ||
    accountId === SYSTEM_AGY_ACCOUNT_ID ||
    accountId === AUTO_AGY_ACCOUNT_ID
  ) {
    return null;
  }
  const profilesRoot = path.join(getAntigravityAccountsDir(), "profiles");
  try {
    const rootStat = await fs.lstat(profilesRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
    const realProfilesRoot = await fs.realpath(profilesRoot);

    const profileRoot = path.join(profilesRoot, accountId);
    const profStat = await fs.lstat(profileRoot);
    if (profStat.isSymbolicLink() || !profStat.isDirectory()) return null;

    const homeDir = path.join(profileRoot, "home");
    const homeStat = await fs.lstat(homeDir);
    if (homeStat.isSymbolicLink() || !homeStat.isDirectory()) return null;

    const realHomeDir = await fs.realpath(homeDir);
    if (!isInsideDir(realProfilesRoot, realHomeDir)) return null;

    return {
      homeDir: realHomeDir,
      cliDir: path.join(realHomeDir, ".gemini", "antigravity-cli"),
    };
  } catch {
    return null;
  }
}

function asNonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Reads non-secret account metadata from Paseo's antigravity-accounts plugin data
 * directory (accounts.json + optional status.json). Never accesses OAuth tokens.
 */
export async function listAntigravityAccounts(): Promise<AntigravityAccountsSnapshot> {
  const dir = getAntigravityAccountsDir();
  const store = await readSafeJsonFile<RawAccountsFile>(path.join(dir, "accounts.json"));
  if (!store) {
    return {
      installed: false,
      defaultAccountId: SYSTEM_AGY_ACCOUNT_ID,
      resolvedDefaultAccountId: SYSTEM_AGY_ACCOUNT_ID,
      accounts: [],
    };
  }

  const statusMap =
    (await readSafeJsonFile<Record<string, RawStatusEntry>>(
      path.join(dir, "status.json"),
    )) ?? {};

  const rawDefault = asNonEmptyString(store.defaultAccountId) || SYSTEM_AGY_ACCOUNT_ID;
  const systemHidden = store.systemHidden === true;
  const systemStatusEntry = statusMap[SYSTEM_AGY_ACCOUNT_ID];
  const systemEmail =
    asNonEmptyString(store.systemEmail) ||
    asNonEmptyString(systemStatusEntry?.quotaEmail);
  const systemLabel =
    asNonEmptyString(store.systemLabel) || systemEmail || "System";
  const systemStatus = asNonEmptyString(systemStatusEntry?.status) || "unknown";
  const systemPlan = asNonEmptyString(systemStatusEntry?.plan?.name);

  const byId = new Map<string, AntigravityAccountOption>();

  const rawProfiles = Array.isArray(store.accounts) ? store.accounts : [];
  for (const item of rawProfiles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as RawProfileEntry;
    const id = asNonEmptyString(entry.id);
    if (
      !id ||
      !VALID_ACCOUNT_ID_RE.test(id) ||
      id === SYSTEM_AGY_ACCOUNT_ID ||
      id === AUTO_AGY_ACCOUNT_ID
    ) {
      continue;
    }
    const verified = await verifyProfileHomeDir(id);
    const st = statusMap[id];
    const email = asNonEmptyString(entry.email) || asNonEmptyString(st?.quotaEmail);
    const label = asNonEmptyString(entry.label) || email || id;
    const status = asNonEmptyString(st?.status) || "unknown";
    const planName = asNonEmptyString(st?.plan?.name);
    const unsafe = Boolean(asNonEmptyString(entry.unsafeDetail));
    byId.set(id, {
      id,
      kind: "profile",
      label,
      email,
      planName,
      status,
      usable: Boolean(verified) && !unsafe && status !== "signed-out",
      isDefault: false,
    });
  }

  if (!systemHidden || byId.size === 0) {
    byId.set(SYSTEM_AGY_ACCOUNT_ID, {
      id: SYSTEM_AGY_ACCOUNT_ID,
      kind: "system",
      label: systemLabel,
      email: systemEmail,
      planName: systemPlan,
      status: systemStatus,
      usable: systemStatus !== "signed-out",
      isDefault: false,
    });
  }

  const ordered: AntigravityAccountOption[] = [];
  const seen = new Set<string>();
  const rawOrder = Array.isArray(store.order) ? store.order : [];
  for (const idVal of rawOrder) {
    const id = asNonEmptyString(idVal);
    const found = id ? byId.get(id) : undefined;
    if (found && !seen.has(id)) {
      seen.add(id);
      ordered.push(found);
    }
  }
  for (const [id, item] of byId) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(item);
    }
  }

  let resolvedDefault = SYSTEM_AGY_ACCOUNT_ID;
  if (rawDefault === AUTO_AGY_ACCOUNT_ID) {
    resolvedDefault =
      ordered.find((a) => a.usable)?.id ??
      ordered[0]?.id ??
      SYSTEM_AGY_ACCOUNT_ID;
  } else if (byId.has(rawDefault)) {
    resolvedDefault = rawDefault;
  } else if (ordered[0]) {
    resolvedDefault = ordered[0].id;
  }

  const accounts = ordered.map((a) => ({
    ...a,
    isDefault: a.id === resolvedDefault,
  }));

  return {
    installed: true,
    defaultAccountId: rawDefault,
    resolvedDefaultAccountId: resolvedDefault,
    accounts,
  };
}

/**
 * Resolves the child-process environment overrides needed to run `agy` under
 * the selected Antigravity Console account.
 *
 * - "" / "auto": follows Antigravity Console's configured default account (if installed).
 * - "default": uses the host system sign-in (returns {}).
 * - "<profileId>": sets HOME + file-backed token storage flags for that profile.
 */
export async function resolveAntigravityAccountEnv(
  accountId: string,
): Promise<Record<string, string>> {
  const trimmed = accountId.trim();
  let targetId = trimmed;

  if (!targetId || targetId === AUTO_AGY_ACCOUNT_ID) {
    const snapshot = await listAntigravityAccounts();
    if (!snapshot.installed) {
      return {};
    }
    targetId = snapshot.resolvedDefaultAccountId;
    if (!targetId || targetId === SYSTEM_AGY_ACCOUNT_ID) {
      return {};
    }
    const verified = await verifyProfileHomeDir(targetId);
    if (!verified) {
      return {};
    }
    return {
      HOME: verified.homeDir,
      SSH_CONNECTION: process.env.SSH_CONNECTION || FAKE_SSH_CONNECTION,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      ANTIGRAVITY_HOME: verified.cliDir,
    };
  }

  if (targetId === SYSTEM_AGY_ACCOUNT_ID) {
    return {};
  }

  const verified = await verifyProfileHomeDir(targetId);
  if (!verified) {
    throw new Error(
      `Antigravity account "${targetId}" is unavailable or its profile home directory does not exist.`,
    );
  }

  return {
    HOME: verified.homeDir,
    SSH_CONNECTION: process.env.SSH_CONNECTION || FAKE_SSH_CONNECTION,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    ANTIGRAVITY_HOME: verified.cliDir,
  };
}
