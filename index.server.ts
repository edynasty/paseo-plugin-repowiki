import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { repowikiSettings } from "./shared/settings";
import {
  wikiCancelJobRpc,
  wikiChatProposalActionRpc,
  wikiChatResetRpc,
  wikiChatSendRpc,
  wikiConfigInspectRpc,
  wikiConfigSyncRpc,
  wikiCustomProjectsRemoveRpc,
  wikiCustomProjectsUpsertRpc,
  wikiExportConfigGetRpc,
  wikiExportConfigSaveRpc,
  wikiExportRpc,
  wikiGithubPagesAutoPublishRpc,
  wikiGithubPagesInstallWorkflowRpc,
  wikiGithubPagesPublishRpc,
  wikiGithubPagesStatusRpc,
  wikiGithubSyncAutoPushRpc,
  wikiGithubSyncInstallRpc,
  wikiGithubSyncPushRpc,
  wikiGithubSyncStatusRpc,
  wikiGitMergeResolveRpc,
  wikiGitMergeSetupRpc,
  wikiGitMergeStatusRpc,
  wikiGitSyncConfigGetRpc,
  wikiGitSyncConfigSaveRpc,
  wikiGitSyncHistoryRpc,
  wikiGitSyncMigrateCheckRpc,
  wikiGitSyncPreviewRpc,
  wikiGitSyncPullRpc,
  wikiGitSyncPushRpc,
  wikiGitSyncRunRpc,
  wikiGitSyncStatusRpc,
  wikiGitSyncTestRpc,
  wikiHooksToggleRpc,
  wikiIgnoredWorkspacesSetRpc,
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
  wikiRwikiStatusRpc,
  wikiScanDirectoriesRpc,
  wikiSearchRpc,
  wikiStatsRpc,
  wikiTriggerAutoUpdateRpc,
  wikiTriggerHistoryRpc,
  wikiVerifyRpc,
} from "./shared/rpc";
import { createHandlers } from "./server/handlers";
import { HookAutoSyncWatcher } from "./server/auto-sync-watcher";
import { publishGithubPagesNow } from "./server/github-pages-sync";
import { pushGithubWikiNow } from "./server/github-wiki-sync";
import {
  getGitSyncConfig,
  getGitSyncStatus,
  runGitSyncPush,
} from "./server/git-sync";
import {
  getDefaultSettings,
  syncManagedRwikiConfigIfNeeded,
  syncSettingsToRwikiConfig,
  WikiJobManager,
} from "./server/rwiki";
import {
  getGithubWikiSyncRecord,
  isWorkspaceIgnored,
} from "./server/workspace-registry";
import {
  WIKI_CHAT_SYSTEM_PROMPT,
  WikiChatManager,
} from "./server/wiki-chat";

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
  jobManager.setOnJobSucceeded(async ({ rootPath, effectiveRoot, action }) => {
    if (action !== "generate" && action !== "update") return;
    // Only auto-push primary repository workspace (not secondary language mirrors)
    if (path.resolve(rootPath) !== path.resolve(effectiveRoot)) return;
    const syncRec = await getGithubWikiSyncRecord(rootPath);
    if (syncRec.autoPush) {
      const res = await pushGithubWikiNow(rootPath, { trigger: "auto-job" });
      if (!res.ok) {
        console.error(
          `[paseo-plugin-repowiki] GitHub Wiki auto-push failed (${rootPath}): ${res.message}`,
        );
      }
    }
    if (syncRec.autoPublishPages) {
      const res = await publishGithubPagesNow(rootPath, { trigger: "auto-job" });
      if (!res.ok) {
        console.error(
          `[paseo-plugin-repowiki] GitHub Pages auto-publish failed (${rootPath}): ${res.message}`,
        );
      }
    }
    // Generic Git Wiki auto-push (Codeup / GitLab / Gitee / GitHub independent branch or in-repo)
    // Only triggers when this machine is explicitly authorized as publisher + autoPush on an allowed branch.
    try {
      const state = await settings.read();
      const rwikiPath =
        state.status === "ready" ? state.values.rwikiPath : undefined;
      const cfgRes = await getGitSyncConfig(rootPath, { rwikiPath });
      const cfg = cfgRes.config;
      if (
        cfg &&
        cfg.mode !== "local" &&
        cfg.role === "publisher" &&
        cfg.autoPush &&
        (cfg.mode === "git-branch" || cfg.autoCommitInRepo)
      ) {
        const stRes = await getGitSyncStatus(rootPath, { rwikiPath });
        if (stRes.report?.onSourceBranch) {
          const pushRes = await runGitSyncPush(rootPath, {
            rwikiPath,
            trigger: "auto-job",
          });
          if (!pushRes.ok) {
            console.error(
              `[paseo-plugin-repowiki] Git Wiki auto-push failed (${rootPath}): ${pushRes.message}`,
            );
          }
        }
      }
    } catch (err) {
      console.error(
        `[paseo-plugin-repowiki] Git Wiki auto-push error (${rootPath}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });
  const autoSyncWatcher = new HookAutoSyncWatcher();
  autoSyncWatcher.start();
  const handlers = createHandlers(settings, jobManager, autoSyncWatcher);
  const chatManager = new WikiChatManager(async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values : getDefaultSettings();
  }, jobManager);

  // On initial hydration, reconcile ~/.config/rwiki/config.yaml only if it is
  // missing or already carries Paseo's managed header (so stale presets like
  // default "codex" never linger for background git hooks while preserving
  // hand-authored user configs). On subsequent setting changes, sync normally.
  let lastSyncedExecutorFingerprint: string | null = null;
  const unsubscribeSettings = settings.subscribe(async (next) => {
    if (next.status !== "ready") return;
    const fingerprint = getExecutorSettingsFingerprint(next.values);
    if (lastSyncedExecutorFingerprint === null) {
      lastSyncedExecutorFingerprint = fingerprint;
      try {
        const res = await syncManagedRwikiConfigIfNeeded(next.values);
        if (!res.ok) {
          console.error(`[paseo-plugin-repowiki] startup config sync warning: ${res.message}`);
        }
      } catch (err) {
        console.error(
          `[paseo-plugin-repowiki] startup config sync error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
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

  // 1) Attach RepoWiki edit tools + system prompt to hidden Wiki Chat background agents.
  // 2) Agent citation hook ("智能体引用"): when enabled and the repository has .rwiki/knowledge,
  //    inform foreground coding agents concisely that RepoWiki is available.
  const unhookAgentOpen = server.addHook("agent.open.before", async ({ request }) => {
    const chatMeta = request.metadata?.["repowiki.chat"];
    if (
      request.background &&
      chatMeta &&
      typeof chatMeta === "object" &&
      !Array.isArray(chatMeta) &&
      typeof (chatMeta as Record<string, unknown>).sessionId === "string"
    ) {
      const sessionId = (chatMeta as Record<string, unknown>).sessionId as string;
      const wikiTools = chatManager.createAgentTools(sessionId);
      return {
        ...request,
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          WIKI_CHAT_SYSTEM_PROMPT,
        ],
        tools: [...(request.tools ?? []), ...wikiTools],
      };
    }

    if (request.background) return;
    const state = await settings.read();
    const enabled =
      state.status === "ready" ? state.values.agentCitationEnabled : true;
    if (!enabled) return;
    if (await isWorkspaceIgnored(request.cwd)) return;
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
  server.handle(wikiRwikiStatusRpc, handlers.rwikiStatus);
  server.handle(wikiConfigSyncRpc, handlers.configSync);
  server.handle(wikiExportRpc, handlers.exportWiki);
  server.handle(wikiHooksToggleRpc, handlers.hooksToggle);
  server.handle(wikiTriggerHistoryRpc, handlers.triggerHistory);
  server.handle(wikiTriggerAutoUpdateRpc, handlers.triggerAutoUpdate);
  server.handle(wikiChatSendRpc, (input, ctx) =>
    chatManager.sendMessage(input, ctx.paseo),
  );
  server.handle(wikiChatProposalActionRpc, (input) =>
    chatManager.handleProposalAction(
      input.sessionId,
      input.proposalId,
      input.action,
    ),
  );
  server.handle(wikiChatResetRpc, async (input, ctx) => {
    await chatManager.resetSession(input.sessionId, ctx.paseo);
    return { ok: true };
  });
  server.handle(wikiInstallRwikiRpc, handlers.installRwiki);
  server.handle(wikiPaseoProvidersRpc, handlers.paseoProviders);
  server.handle(wikiRegistryGetRpc, handlers.registryGet);
  server.handle(wikiIgnoredWorkspacesSetRpc, handlers.ignoredWorkspacesSet);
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
  server.handle(wikiGithubSyncStatusRpc, handlers.githubSyncStatus);
  server.handle(wikiGithubSyncInstallRpc, handlers.githubSyncInstall);
  server.handle(wikiGithubSyncPushRpc, handlers.githubSyncPush);
  server.handle(wikiGithubSyncAutoPushRpc, handlers.githubSyncAutoPush);
  server.handle(wikiGithubPagesStatusRpc, handlers.githubPagesStatus);
  server.handle(wikiGithubPagesPublishRpc, handlers.githubPagesPublish);
  server.handle(wikiGithubPagesAutoPublishRpc, handlers.githubPagesAutoPublish);
  server.handle(
    wikiGithubPagesInstallWorkflowRpc,
    handlers.githubPagesInstallWorkflow,
  );
  server.handle(wikiStatsRpc, handlers.stats);
  server.handle(wikiGitSyncStatusRpc, handlers.gitSyncStatus);
  server.handle(wikiGitSyncConfigGetRpc, handlers.gitSyncConfigGet);
  server.handle(wikiGitSyncConfigSaveRpc, handlers.gitSyncConfigSave);
  server.handle(wikiGitSyncTestRpc, handlers.gitSyncTest);
  server.handle(wikiGitSyncPullRpc, handlers.gitSyncPull);
  server.handle(wikiGitSyncPushRpc, handlers.gitSyncPush);
  server.handle(wikiGitSyncRunRpc, handlers.gitSyncRun);
  server.handle(wikiGitSyncHistoryRpc, handlers.gitSyncHistory);
  server.handle(wikiGitSyncMigrateCheckRpc, handlers.gitSyncMigrateCheck);
  server.handle(wikiGitSyncPreviewRpc, handlers.gitSyncPreview);
  server.handle(wikiGitMergeStatusRpc, handlers.gitMergeStatus);
  server.handle(wikiGitMergeSetupRpc, handlers.gitMergeSetup);
  server.handle(wikiGitMergeResolveRpc, handlers.gitMergeResolve);

  return async () => {
    unsubscribeSettings();
    unhookAgentOpen();
    await autoSyncWatcher.stop();
    await chatManager.shutdownAll();
    await jobManager.shutdownAll();
  };
}
