import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { buildAugmentedEnv } from "./rwiki";

export const SUPPORTED_WIKI_LANGUAGES = ["en", "zh-CN"] as const;

export function normalizeWikiLanguage(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "zh" || lower === "zh-cn" || lower === "zh_cn" || lower === "zh-hans") {
    return "zh-CN";
  }
  if (lower === "en" || lower === "en-us" || lower === "en-gb") {
    return "en";
  }
  return trimmed;
}

export function makeJobKey(rootPath: string, language?: string): string {
  const norm = normalizeWikiLanguage(language);
  return norm ? `${rootPath}::${norm}` : rootPath;
}

async function existsFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function existsDir(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/** Reads the language configured in `<dir>/.rwiki/config.yaml`, or null if uninitialized. */
export async function readDirWikiLanguage(dir: string): Promise<string | null> {
  const cfgPath = path.join(dir, ".rwiki", "config.yaml");
  try {
    const raw = await fs.readFile(cfgPath, "utf8");
    const match = raw.match(/^\s*language\s*:\s*["']?([^"'\r\n#]+)["']?/m);
    const parsed = normalizeWikiLanguage(match?.[1]);
    return parsed || "en";
  } catch {
    return null;
  }
}

function sanitizeDirSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+$/, "project");
  return cleaned || "project";
}

export async function getSecondaryLangWorkspaceDir(
  rootPath: string,
  language: string,
): Promise<string> {
  let canonical = path.resolve(rootPath);
  try {
    canonical = await fs.realpath(canonical);
  } catch {
    // keep resolved path
  }
  const hash = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const langSegment = sanitizeDirSegment(normalizeWikiLanguage(language) || "en");
  const projectSegment = sanitizeDirSegment(path.basename(canonical) || "project");
  return path.join(
    os.homedir(),
    ".paseo",
    "plugin-data",
    "paseo-plugin-repowiki",
    "lang-wikis",
    hash,
    langSegment,
    projectSegment,
  );
}

export interface ResolvedWikiTarget {
  effectiveRoot: string;
  effectiveLanguage: string;
  primaryLanguage: string | null;
  availableLanguages: string[];
  isSecondary: boolean;
  initialized: boolean;
}

export async function listAvailableLanguages(rootPath: string): Promise<{
  primaryLanguage: string | null;
  availableLanguages: string[];
}> {
  const primaryLanguage = await readDirWikiLanguage(rootPath);
  const available = new Set<string>();
  if (primaryLanguage) {
    available.add(primaryLanguage);
  }
  await Promise.all(
    SUPPORTED_WIKI_LANGUAGES.map(async (lang) => {
      if (lang === primaryLanguage) return;
      const dir = await getSecondaryLangWorkspaceDir(rootPath, lang);
      const detected = await readDirWikiLanguage(dir);
      if (detected) {
        available.add(lang);
      }
    }),
  );
  return {
    primaryLanguage,
    availableLanguages: [...available],
  };
}

export async function resolveWikiTarget(
  rootPath: string,
  requestedLanguage?: string,
): Promise<ResolvedWikiTarget> {
  const { primaryLanguage, availableLanguages } =
    await listAvailableLanguages(rootPath);
  const req = normalizeWikiLanguage(requestedLanguage);

  // Default (no explicit language): use the repository's primary wiki.
  if (!req) {
    return {
      effectiveRoot: rootPath,
      effectiveLanguage: primaryLanguage || "zh-CN",
      primaryLanguage,
      availableLanguages,
      isSecondary: false,
      initialized: primaryLanguage !== null,
    };
  }

  // Repository not initialized yet: whichever language the user starts with becomes primary.
  if (primaryLanguage === null) {
    return {
      effectiveRoot: rootPath,
      effectiveLanguage: req,
      primaryLanguage: null,
      availableLanguages,
      isSecondary: false,
      initialized: false,
    };
  }

  // Requested language matches the repo's native .rwiki/ language.
  if (req === primaryLanguage) {
    return {
      effectiveRoot: rootPath,
      effectiveLanguage: primaryLanguage,
      primaryLanguage,
      availableLanguages,
      isSecondary: false,
      initialized: true,
    };
  }

  // Secondary language: isolated workspace under Paseo plugin data dir (keeps repo git-clean).
  const secondaryDir = await getSecondaryLangWorkspaceDir(rootPath, req);
  const secondaryLang = await readDirWikiLanguage(secondaryDir);
  return {
    effectiveRoot: secondaryDir,
    effectiveLanguage: req,
    primaryLanguage,
    availableLanguages,
    isSecondary: true,
    initialized: secondaryLang !== null,
  };
}

async function getGitHead(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execCommand("git", ["-C", dir, "rev-parse", "--verify", "HEAD"], {
      env: buildAugmentedEnv(),
      timeout: 5_000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function copyNonGitProjectFiles(srcDir: string, dstDir: string): Promise<void> {
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === ".git" ||
      entry.name === ".rwiki" ||
      entry.name === "node_modules" ||
      entry.name === ".next" ||
      entry.name === "dist"
    ) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyNonGitProjectFiles(srcPath, dstPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

async function ensureGitExcludeRwiki(repoDir: string): Promise<void> {
  const excludePath = path.join(repoDir, ".git", "info", "exclude");
  try {
    await fs.mkdir(path.dirname(excludePath), { recursive: true });
    let content = "";
    try {
      content = await fs.readFile(excludePath, "utf8");
    } catch {
      content = "";
    }
    if (!content.includes("/.rwiki/")) {
      const prefix = content && !content.endsWith("\n") ? "\n" : "";
      await fs.writeFile(excludePath, `${content}${prefix}/.rwiki/\n`, "utf8");
    }
  } catch {
    // non-fatal
  }
}

const secondaryPrepLocks = new Map<string, Promise<void>>();

/**
 * Ensures the secondary-language workspace mirrors the source repository cleanly
 * while keeping the secondary language's `.rwiki` directory completely independent
 * from the source repository's `.rwiki` and git working tree.
 * Serialized per secondaryDir so concurrent RPCs cannot collide on git/fs ops.
 */
export function prepareSecondaryLangWorkspace(
  sourceRoot: string,
  secondaryDir: string,
  mode: "init" | "sync",
): Promise<void> {
  const prev = secondaryPrepLocks.get(secondaryDir) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => prepareSecondaryLangWorkspaceInternal(sourceRoot, secondaryDir, mode));
  secondaryPrepLocks.set(secondaryDir, next);
  void next.finally(() => {
    if (secondaryPrepLocks.get(secondaryDir) === next) {
      secondaryPrepLocks.delete(secondaryDir);
    }
  });
  return next;
}

async function prepareSecondaryLangWorkspaceInternal(
  sourceRoot: string,
  secondaryDir: string,
  mode: "init" | "sync",
): Promise<void> {
  const sourceHead = await getGitHead(sourceRoot);
  const secondaryHasGit = await existsDir(path.join(secondaryDir, ".git"));

  if (sourceHead) {
    if (!secondaryHasGit) {
      await fs.rm(secondaryDir, { recursive: true, force: true });
      await fs.mkdir(path.dirname(secondaryDir), { recursive: true });
      await execCommand(
        "git",
        ["clone", "--local", "--quiet", sourceRoot, secondaryDir],
        {
          env: buildAugmentedEnv(),
          timeout: 300_000,
        },
      );
      // Drop any inherited primary-language .rwiki so secondary language starts fresh.
      await fs.rm(path.join(secondaryDir, ".rwiki"), {
        recursive: true,
        force: true,
      });
      await ensureGitExcludeRwiki(secondaryDir);
      return;
    }

    if (mode === "sync") {
      const secondaryHead = await getGitHead(secondaryDir);
      if (secondaryHead === sourceHead) {
        return;
      }

      const rwikiDir = path.join(secondaryDir, ".rwiki");
      const keepDir = `${secondaryDir}.__rwiki_keep_${process.pid}_${Date.now()}`;
      const hadRwiki = await existsDir(rwikiDir);

      if (hadRwiki) {
        await fs.rename(rwikiDir, keepDir);
      }
      try {
        await execCommand(
          "git",
          ["-C", secondaryDir, "fetch", "--quiet", sourceRoot, "HEAD"],
          {
            env: buildAugmentedEnv(),
            timeout: 30_000,
          },
        );
        await execCommand(
          "git",
          ["-C", secondaryDir, "checkout", "--detach", "--force", "FETCH_HEAD"],
          {
            env: buildAugmentedEnv(),
            timeout: 30_000,
          },
        );
        // Remove any committed primary-language .rwiki brought in by checkout
        await fs.rm(rwikiDir, { recursive: true, force: true });
      } finally {
        if (hadRwiki && (await existsDir(keepDir))) {
          await fs.rename(keepDir, rwikiDir);
        }
      }
      await ensureGitExcludeRwiki(secondaryDir);
    }
    return;
  }

  // Non-git directory fallback
  const hasSecondaryRwiki = await existsFile(
    path.join(secondaryDir, ".rwiki", "config.yaml"),
  );
  if (mode === "init" || !hasSecondaryRwiki) {
    await fs.mkdir(secondaryDir, { recursive: true });
    await copyNonGitProjectFiles(sourceRoot, secondaryDir);
  }
}
