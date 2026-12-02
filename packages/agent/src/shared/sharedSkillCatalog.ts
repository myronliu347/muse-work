import { join } from "path";
import { homedir } from "os";
import {
  discoverDiskSkills,
  type DiskSkillDiscoveryOptions,
  type DiskSkillSnapshot,
} from "./diskSkillDiscovery.js";
import type { SkillMetadata } from "../types/skills.js";
import { resolveWorkdirKey } from "./pathKey.js";
import {
  DEFAULT_IGNORED_MATCHERS,
  FileWatcherService,
  isDotEntry,
  type FileWatcherConfig,
} from "../services/fileWatcher.js";
import { logger } from "../utils/globalLogger.js";
import { CONFIG_DIR_NAME } from "../utils/constants.js";

export type SkillCatalogListener = (
  snapshot: DiskSkillSnapshot,
) => void | Promise<void>;

export type SkillCatalogHandle = {
  getSnapshot(): DiskSkillSnapshot;
  unsubscribe(): void;
};

type CatalogAcquireOptions = {
  watch: boolean;
  discovery?: Omit<DiskSkillDiscoveryOptions, "workdir">;
};

type CatalogEntry = {
  workdir: string;
  discovery: Omit<DiskSkillDiscoveryOptions, "workdir">;
  refCount: number;
  snapshot: DiskSkillSnapshot;
  /** Watches project-scoped skill dirs only (user dirs are global). */
  fileWatcher: FileWatcherService | null;
  listeners: Set<SkillCatalogListener>;
  refreshChain: Promise<void>;
  /** Coalesces a burst of watcher events into one rescan (installers unpack
   *  dozens of files in a few hundred milliseconds). */
  reloadTimer: ReturnType<typeof setTimeout> | null;
  initPromise: Promise<void> | null;
  closed: boolean;
  wantWatch: boolean;
  watching: boolean;
};

const catalogs = new Map<string, CatalogEntry>();

let globalPersonalSkillWatcher: FileWatcherService | null = null;
let globalPersonalSkillWatchUsers = 0;

/**
 * Watcher options for skill hot reload.
 *
 * Skill roots are the one place where **other processes** install into a
 * directory we watch: installers unpack into a staging directory and
 * `rename()` it into place. Native `fs.watch` holds a handle per directory on
 * Windows, and renaming a tree that has a watched descendant fails with EPERM
 * — so on Windows we poll instead (no directory handles; ~2s latency) and
 * everywhere we skip dot-prefixed staging entries.
 *
 * `depth: 2` is root → `<skill>/` → one nested level: enough to see
 * `<skill>/SKILL.md` and a skill being replaced, without walking a large asset
 * tree.
 */
export function skillWatcherOptions(): Partial<FileWatcherConfig> {
  return {
    depth: 2,
    ignored: [...DEFAULT_IGNORED_MATCHERS, isDotEntry],
    ...(process.platform === "win32"
      ? { usePolling: true, pollInterval: 1000 }
      : {}),
  };
}

/** One burst of installer events should cost exactly one rescan. */
const SKILL_RELOAD_DEBOUNCE_MS = 300;

function emptySnapshot(): DiskSkillSnapshot {
  return {
    metadata: new Map(),
    content: new Map(),
    errors: [],
  };
}

function personalSkillWatchPaths(
  discovery: Omit<DiskSkillDiscoveryOptions, "workdir">,
): string[] {
  return [
    discovery.personalSkillsPath ?? join(homedir(), CONFIG_DIR_NAME, "skills"),
    discovery.personalClaudeSkillsPath ??
      join(homedir(), ".claude", "skills"),
    discovery.personalAgentsSkillsPath ??
      join(homedir(), ".agents", "skills"),
  ];
}

function projectSkillWatchPaths(
  workdir: string,
): string[] {
  return [
    join(workdir, CONFIG_DIR_NAME, "skills"),
    join(workdir, ".claude", "skills"),
    join(workdir, ".agents", "skills"),
  ];
}

function skillWatchEventShouldRefresh(event: {
  path: string;
  type: string;
}): boolean {
  return (
    event.path.endsWith("SKILL.md") ||
    event.type === "delete" ||
    event.type === "create"
  );
}

/**
 * Debounce a watcher-driven rescan: every event pushes the window out, so a
 * burst costs exactly one rescan once it settles (the same 300ms window
 * Claude Code uses in its skill change detector).
 */
function scheduleCatalogRefresh(entry: CatalogEntry): void {
  if (entry.reloadTimer) {
    clearTimeout(entry.reloadTimer);
  }
  entry.reloadTimer = setTimeout(() => {
    entry.reloadTimer = null;
    if (entry.closed) return;
    requestSkillCatalogRefresh(entry.workdir).catch((error) => {
      logger?.error("Failed to refresh skills after change:", error);
    });
  }, SKILL_RELOAD_DEBOUNCE_MS);
}

async function ensureGlobalPersonalSkillWatcher(
  discovery: Omit<DiskSkillDiscoveryOptions, "workdir">,
): Promise<void> {
  if (globalPersonalSkillWatcher) return;
  globalPersonalSkillWatcher = new FileWatcherService(
    logger,
    skillWatcherOptions(),
  );
  for (const pathToWatch of personalSkillWatchPaths(discovery)) {
    await globalPersonalSkillWatcher.watchFile(pathToWatch, (event) => {
      if (!skillWatchEventShouldRefresh(event)) return;
      for (const catalogEntry of catalogs.values()) {
        if (!catalogEntry.closed) {
          scheduleCatalogRefresh(catalogEntry);
        }
      }
    });
  }
}

async function attachCatalogWatchers(entry: CatalogEntry): Promise<void> {
  if (entry.watching || entry.closed || !entry.wantWatch) return;
  entry.watching = true;
  globalPersonalSkillWatchUsers++;
  await ensureGlobalPersonalSkillWatcher(entry.discovery);
  if (!entry.fileWatcher) {
    entry.fileWatcher = new FileWatcherService(logger, skillWatcherOptions());
    for (const pathToWatch of projectSkillWatchPaths(entry.workdir)) {
      await entry.fileWatcher.watchFile(pathToWatch, (event) => {
        if (!skillWatchEventShouldRefresh(event)) return;
        scheduleCatalogRefresh(entry);
      });
    }
  }
}

async function releaseGlobalPersonalSkillWatcher(): Promise<void> {
  globalPersonalSkillWatchUsers = Math.max(0, globalPersonalSkillWatchUsers - 1);
  if (globalPersonalSkillWatchUsers > 0 || !globalPersonalSkillWatcher) return;
  await globalPersonalSkillWatcher.cleanup();
  globalPersonalSkillWatcher = null;
}

async function teardownCatalogEntry(entry: CatalogEntry): Promise<void> {
  entry.closed = true;
  if (entry.reloadTimer) {
    clearTimeout(entry.reloadTimer);
    entry.reloadTimer = null;
  }
  entry.listeners.clear();
  const watcher = entry.fileWatcher;
  entry.fileWatcher = null;
  await watcher?.cleanup();
  if (entry.watching) {
    entry.watching = false;
    await releaseGlobalPersonalSkillWatcher();
  }
}

async function runRefresh(entry: CatalogEntry): Promise<void> {
  const run = entry.refreshChain.then(async () => {
    if (entry.closed) return;
    entry.snapshot = await discoverDiskSkills({
      workdir: entry.workdir,
      ...entry.discovery,
    });
    for (const listener of entry.listeners) {
      try {
        await listener(entry.snapshot);
      } catch (error) {
        logger?.error(
          `SharedSkillCatalog listener error: ${(error as Error).message}`,
        );
      }
    }
  });
  entry.refreshChain = run.catch(() => {});
  return run;
}

async function ensureInitialized(entry: CatalogEntry): Promise<void> {
  if (entry.initPromise) {
    return entry.initPromise;
  }
  entry.initPromise = (async () => {
    if (entry.closed) return;
    await runRefresh(entry);
  })();
  return entry.initPromise;
}

export async function acquireSkillCatalog(
  workdir: string,
  options: CatalogAcquireOptions,
  listener: SkillCatalogListener,
): Promise<SkillCatalogHandle> {
  const key = resolveWorkdirKey(workdir);
  const discovery = options.discovery ?? {};
  let entry = catalogs.get(key);
  if (!entry) {
    entry = {
      workdir,
      discovery,
      refCount: 0,
      snapshot: emptySnapshot(),
      fileWatcher: null,
      listeners: new Set(),
      refreshChain: Promise.resolve(),
      reloadTimer: null,
      initPromise: null,
      closed: false,
      wantWatch: false,
      watching: false,
    };
    catalogs.set(key, entry);
  }

  if (entry.closed) {
    entry.closed = false;
    entry.initPromise = null;
  }

  entry.wantWatch = entry.wantWatch || options.watch;
  entry.refCount++;
  entry.listeners.add(listener);

  const alreadyInitialized = entry.initPromise !== null;
  await ensureInitialized(entry);
  if (entry.wantWatch) {
    await attachCatalogWatchers(entry);
  }
  if (alreadyInitialized) {
    await listener(entry.snapshot);
  }

  return {
    getSnapshot: () => entry!.snapshot,
    unsubscribe: () => {
      const current = catalogs.get(key);
      if (!current || !current.listeners.has(listener)) return;
      current.listeners.delete(listener);
      current.refCount = Math.max(0, current.refCount - 1);
      if (current.refCount <= 0) {
        catalogs.delete(key);
        void teardownCatalogEntry(current);
      }
    },
  };
}

export async function refreshAllSkillCatalogs(): Promise<void> {
  await Promise.all([...catalogs.values()].map((entry) => runRefresh(entry)));
}

export function requestSkillCatalogRefresh(workdir: string): Promise<void> {
  const key = resolveWorkdirKey(workdir);
  const entry = catalogs.get(key);
  if (!entry) {
    return Promise.resolve();
  }
  return runRefresh(entry);
}

/** Read disk skill metadata without acquire/release (uses live catalog snapshot when present). */
export async function peekDiskSkillMetadataForWorkdir(
  workdir: string,
): Promise<SkillMetadata[]> {
  const key = resolveWorkdirKey(workdir);
  const entry = catalogs.get(key);
  if (entry && !entry.closed) {
    return Array.from(entry.snapshot.metadata.values());
  }
  const snapshot = await discoverDiskSkills({ workdir });
  return Array.from(snapshot.metadata.values());
}

export async function resetSharedSkillCatalogForTests(): Promise<void> {
  for (const entry of catalogs.values()) {
    await entry.fileWatcher?.cleanup();
  }
  if (globalPersonalSkillWatcher) {
    await globalPersonalSkillWatcher.cleanup();
    globalPersonalSkillWatcher = null;
  }
  globalPersonalSkillWatchUsers = 0;
  catalogs.clear();
}
