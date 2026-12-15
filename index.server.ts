import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { repowikiSettings } from "./shared/settings";
import {
  wikiCancelJobRpc,
  wikiConfigInspectRpc,
  wikiConfigSyncRpc,
  wikiCustomProjectsRemoveRpc,
  wikiCustomProjectsUpsertRpc,
  wikiExportConfigGetRpc,
  wikiExportConfigSaveRpc,
  wikiExportRpc,
  wikiHooksToggleRpc,
  wikiInstallRwikiRpc,
  wikiJobStatusRpc,
  wikiOverviewRpc,
  wikiPaseoProvidersRpc,
  wikiProjectSpacesRemoveCompositeRpc,
  wikiProjectSpacesRemoveFolderRpc,
  wikiProjectSpacesSetActiveRpc,
  wikiProjectSpacesUpsertCompositeRpc,
  wikiProjectSpacesUpsertFoldersRpc,
  wikiProjectsSummaryRpc,
  wikiReadRpc,
  wikiRegistryGetRpc,
  wikiRunActionRpc,
  wikiScanDirectoriesRpc,
  wikiSearchRpc,
  wikiVerifyRpc,
} from "./shared/rpc";
import { createHandlers } from "./server/handlers";
import { syncSettingsToRwikiConfig, WikiJobManager } from "./server/rwiki";

async function hasKnowledgeDir(cwd: string | undefined): Promise<boolean> {
  if (!cwd) return false;
  try {
    const rwikiStat = await fs.lstat(path.join(cwd, ".rwiki"));
    if (rwikiStat.isSymbolicLink() || !rwikiStat.isDirectory()) return false;
    const knowledgeStat = await fs.lstat(path.join(cwd, ".rwiki", "knowledge"));
    return !knowledgeStat.isSymbolicLink() && knowledgeStat.isDirectory();
  } catch {
    return false;
  }
}

function getExecutorSettingsFingerprint(values: Record<string, unknown>): string {
  return JSON.stringify({
    rwikiPath: values.rwikiPath,
    executorMode: values.executorMode,
    profileName: values.profileName,
    syncToRwikiConfig: values.syncToRwikiConfig,
    paseoProvider: values.paseoProvider,
    paseoModel: values.paseoModel,
    paseoReasoningEffort: values.paseoReasoningEffort,
    agyAccount: values.agyAccount,
    providerPreset: values.providerPreset,
    protocol: values.protocol,
    baseUrl: values.baseUrl,
    model: values.model,
    apiKeyEnv: values.apiKeyEnv,
    reasoningEffort: values.reasoningEffort,
    agentPreset: values.agentPreset,
    agentModel: values.agentModel,
    agentProfile: values.agentProfile,
    agentReasoningEffort: values.agentReasoningEffort,
    concurrency: values.concurrency,
    contextTokens: values.contextTokens,
    maxReadLines: values.maxReadLines,
    maxToolBytes: values.maxToolBytes,
    maxOutputTokens: values.maxOutputTokens,
    maxRequests: values.maxRequests,
    maxTokens: values.maxTokens,
    timeoutSeconds: values.timeoutSeconds,
  });
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(repowikiSettings);
  const jobManager = new WikiJobManager();
  const handlers = createHandlers(settings, jobManager);

  // Do not silently overwrite ~/.config/rwiki/config.yaml on initial plugin startup;
  // only sync when the user changes executor-related settings after initial hydration.
  let lastSyncedExecutorFingerprint: string | null = null;
  const unsubscribeSettings = settings.subscribe(async (next) => {
    if (next.status !== "ready") return;
    const fingerprint = getExecutorSettingsFingerprint(next.values);
    if (lastSyncedExecutorFingerprint === null) {
      lastSyncedExecutorFingerprint = fingerprint;
      return;
    }
    if (fingerprint === lastSyncedExecutorFingerprint) return;
    lastSyncedExecutorFingerprint = fingerprint;
    if (!next.values.syncToRwikiConfig) return;
    if (next.values.executorMode === "rwiki-config") return;
    try {
      const result = await syncSettingsToRwikiConfig(next.values);
      if (!result.ok) {
        console.error(`[paseo-plugin-repowiki] config sync warning: ${result.message}`);
      }
    } catch (err) {
      console.error(
        `[paseo-plugin-repowiki] config sync error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  // Agent citation hook ("智能体引用"): when enabled and the repository has .rwiki/knowledge,
  // inform coding agents concisely that RepoWiki is available.
  const unhookAgentOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    const state = await settings.read();
    const enabled =
      state.status === "ready" ? state.values.agentCitationEnabled : true;
    if (!enabled) return;
    if (!(await hasKnowledgeDir(request.cwd))) return;
    return {
      ...request,
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        "This repository maintains a RepoWiki knowledge base in .rwiki/knowledge. Use `rwiki overview`, `rwiki search`, `rwiki read`, and `rwiki sources` for fast architectural context while treating source files as final authority.",
      ],
    };
  });

  server.handle(wikiProjectsSummaryRpc, handlers.projectsSummary);
  server.handle(wikiOverviewRpc, handlers.overview);
  server.handle(wikiReadRpc, handlers.read);
  server.handle(wikiSearchRpc, handlers.search);
  server.handle(wikiVerifyRpc, handlers.verify);
  server.handle(wikiRunActionRpc, handlers.runAction);
  server.handle(wikiJobStatusRpc, handlers.jobStatus);
  server.handle(wikiCancelJobRpc, handlers.cancelJob);
  server.handle(wikiConfigInspectRpc, handlers.configInspect);
  server.handle(wikiConfigSyncRpc, handlers.configSync);
  server.handle(wikiExportRpc, handlers.exportWiki);
  server.handle(wikiHooksToggleRpc, handlers.hooksToggle);
  server.handle(wikiInstallRwikiRpc, handlers.installRwiki);
  server.handle(wikiPaseoProvidersRpc, handlers.paseoProviders);
  server.handle(wikiRegistryGetRpc, handlers.registryGet);
  server.handle(wikiCustomProjectsUpsertRpc, handlers.customProjectsUpsert);
  server.handle(wikiCustomProjectsRemoveRpc, handlers.customProjectsRemove);
  server.handle(wikiScanDirectoriesRpc, handlers.scanDirectories);
  server.handle(
    wikiProjectSpacesUpsertFoldersRpc,
    handlers.projectSpacesUpsertFolders,
  );
  server.handle(
    wikiProjectSpacesRemoveFolderRpc,
    handlers.projectSpacesRemoveFolder,
  );
  server.handle(
    wikiProjectSpacesUpsertCompositeRpc,
    handlers.projectSpacesUpsertComposite,
  );
  server.handle(
    wikiProjectSpacesRemoveCompositeRpc,
    handlers.projectSpacesRemoveComposite,
  );
  server.handle(
    wikiProjectSpacesSetActiveRpc,
    handlers.projectSpacesSetActive,
  );
  server.handle(wikiExportConfigGetRpc, handlers.exportConfigGet);
  server.handle(wikiExportConfigSaveRpc, handlers.exportConfigSave);

  return async () => {
    unsubscribeSettings();
    unhookAgentOpen();
    await jobManager.shutdownAll();
  };
}
