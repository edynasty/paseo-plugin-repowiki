import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import {
  Loading,
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type AgentPreset,
  type ApiProtocol,
  type ExecutorMode,
  PROVIDER_PRESET_DEFAULTS,
  type ProviderPreset,
  type ReasoningEffort,
  type RepoWikiSettingsValues,
  type WikiLanguage,
  repowikiSettings,
  repowikiSettingsSchema,
} from "../shared/settings";
import {
  wikiConfigInspectRpc,
  wikiConfigSyncRpc,
  wikiInstallRwikiRpc,
  wikiPaseoProvidersRpc,
} from "../shared/rpc";
import { InstallRwikiConfirmModal } from "./InstallRwikiConfirmModal";
import { repowikiMessages } from "./i18n";

const CONTEXT_TOKEN_PRESET_VALUES = new Set([
  "0",
  "32768",
  "65536",
  "131072",
  "200000",
]);

const PROTOCOL_OPTIONS: readonly { label: string; value: ApiProtocol }[] = [
  { label: "openai-chat", value: "openai-chat" },
  { label: "openai-responses", value: "openai-responses" },
];

const AGENT_PRESET_OPTIONS: readonly { label: string; value: AgentPreset }[] = [
  { label: "Codex CLI", value: "codex" },
  { label: "Claude Code", value: "claude" },
  { label: "OpenCode", value: "opencode" },
  { label: "Oh-My-Pi (omp)", value: "omp" },
  { label: "Antigravity (agy)", value: "agy" },
  { label: "Cursor Agent", value: "cursor" },
];

function parseIntSafe(
  raw: string,
  fallback: number,
  min: number,
  max?: number,
): number {
  const n = Number.parseInt(raw.trim(), 10);
  if (Number.isNaN(n)) return fallback;
  const clamped = Math.max(min, n);
  return max !== undefined ? Math.min(max, clamped) : clamped;
}

export function RepoWikiSettingsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(repowikiMessages);
  const toast = useToast();
  const queryClient = useQueryClient();
  const settingsState = useSettings(repowikiSettings);
  const inspectConfig = useRpc(wikiConfigInspectRpc);
  const syncConfig = useRpc(wikiConfigSyncRpc);
  const installRwiki = useRpc(wikiInstallRwikiRpc);
  const fetchPaseoProviders = useRpc(wikiPaseoProvidersRpc);

  const [draft, setDraft] = useState<RepoWikiSettingsValues>(() =>
    settingsState.status === "ready"
      ? settingsState.values
      : repowikiSettingsSchema.parse({}),
  );
  const [hydratedRevision, setHydratedRevision] = useState<string | null>(() =>
    settingsState.status === "ready" ? settingsState.revision : null,
  );
  const [dirty, setDirty] = useState(false);
  const [releaseConfirmOpen, setReleaseConfirmOpen] = useState(false);
  const [goConfirmOpen, setGoConfirmOpen] = useState(false);
  const [contextInputRev, setContextInputRev] = useState(0);

  const baseUrlRef = useRef<SettingsInputHandle | null>(null);
  const modelRef = useRef<SettingsInputHandle | null>(null);
  const apiKeyEnvRef = useRef<SettingsInputHandle | null>(null);
  const agentModelRef = useRef<SettingsInputHandle | null>(null);

  const executorModeOptions = useMemo<
    readonly { label: string; value: ExecutorMode }[]
  >(
    () => [
      { label: t("settings.execModePaseo"), value: "paseo" },
      { label: t("settings.execModeApi"), value: "api" },
      { label: t("settings.execModeAgent"), value: "agent" },
      { label: t("settings.execModeLocal"), value: "rwiki-config" },
    ],
    [t],
  );

  const providerPresetOptions = useMemo<
    readonly { label: string; value: ProviderPreset }[]
  >(
    () => [
      { label: "DeepSeek", value: "deepseek" },
      { label: "OpenAI", value: "openai" },
      { label: "OpenRouter", value: "openrouter" },
      { label: t("settings.apiPresetOllama"), value: "ollama" },
      { label: t("settings.apiPresetCustom"), value: "custom" },
    ],
    [t],
  );

  const reasoningOptions = useMemo<
    readonly { label: string; value: ReasoningEffort }[]
  >(
    () => [
      { label: t("settings.reasoningDefault"), value: "" },
      { label: "low", value: "low" },
      { label: "medium", value: "medium" },
      { label: "high", value: "high" },
      { label: "xhigh", value: "xhigh" },
      { label: "max", value: "max" },
    ],
    [t],
  );

  const languageOptions = useMemo<
    readonly { label: string; value: WikiLanguage }[]
  >(
    () => [
      { label: t("settings.langZh"), value: "zh-CN" },
      { label: t("settings.langEn"), value: "en" },
    ],
    [t],
  );

  const contextTokenPresetOptions = useMemo<
    readonly { label: string; value: string }[]
  >(
    () => [
      { label: t("settings.ctxDefault"), value: "0" },
      { label: t("settings.ctx32k"), value: "32768" },
      { label: t("settings.ctx64k"), value: "65536" },
      { label: t("settings.ctx128k"), value: "131072" },
      { label: t("settings.ctx200k"), value: "200000" },
      { label: t("settings.ctxCustom"), value: "custom" },
    ],
    [t],
  );

  const maxReadLinesOptions = useMemo<
    readonly { label: string; value: string }[]
  >(
    () => [
      { label: t("settings.readLines100"), value: "100" },
      { label: t("settings.readLines150"), value: "150" },
      { label: t("settings.readLines250"), value: "250" },
      { label: t("settings.readLines400"), value: "400" },
    ],
    [t],
  );

  const maxToolBytesOptions = useMemo<
    readonly { label: string; value: string }[]
  >(
    () => [
      { label: t("settings.toolBytes8k"), value: "8192" },
      { label: t("settings.toolBytes12k"), value: "12288" },
      { label: t("settings.toolBytes24k"), value: "24576" },
    ],
    [t],
  );

  useEffect(() => {
    if (
      settingsState.status === "ready" &&
      settingsState.revision !== hydratedRevision
    ) {
      setDraft(settingsState.values);
      setHydratedRevision(settingsState.revision);
      setDirty(false);
    }
  }, [settingsState, hydratedRevision]);

  const [forceCheckSeq, setForceCheckSeq] = useState(0);

  const inspectQuery = useQuery({
    queryKey: ["repowiki", "config", "inspect", draft.rwikiPath, forceCheckSeq],
    queryFn: () =>
      inspectConfig({
        rwikiPathOverride: draft.rwikiPath,
        forceCheck: forceCheckSeq > 0,
      }),
    staleTime: 10_000,
  });

  const paseoProvidersQuery = useQuery({
    queryKey: ["repowiki", "paseo-providers"],
    queryFn: () => fetchPaseoProviders({}),
    staleTime: 30_000,
  });

  const installMutation = useMutation({
    mutationFn: (method: "release" | "go") => installRwiki({ method }),
    onSuccess: async (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        await queryClient.invalidateQueries({ queryKey: ["repowiki"] });
        await inspectQuery.refetch();
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const paseoProviders = paseoProvidersQuery.data?.providers ?? [];
  const agyAccounts = paseoProvidersQuery.data?.agyAccounts ?? [];
  const agyDefaultAccountId =
    paseoProvidersQuery.data?.agyDefaultAccountId ?? "default";

  const selectedPaseoProvider = useMemo(
    () => paseoProviders.find((p) => p.id === draft.paseoProvider) ?? null,
    [paseoProviders, draft.paseoProvider],
  );

  const antigravityProvider = useMemo(
    () =>
      paseoProviders.find(
        (p) => p.id.toLowerCase() === "antigravity" || p.rwikiPreset === "agy",
      ) ?? null,
    [paseoProviders],
  );

  const agyAccountOptions = useMemo(() => {
    const defaultAccount =
      agyAccounts.find((a) => a.id === agyDefaultAccountId) ??
      agyAccounts.find((a) => a.isDefault) ??
      null;
    const defaultDisplay = defaultAccount
      ? defaultAccount.email || defaultAccount.label
      : "";
    const opts: { label: string; value: string }[] = [
      {
        value: "",
        label: defaultDisplay
          ? t("settings.agyAccountFollowDefault", { current: defaultDisplay })
          : t("settings.agyAccountDefaultOption"),
      },
    ];
    for (const acc of agyAccounts) {
      const baseName =
        acc.kind === "system"
          ? `${t("settings.agyAccountSystemPrefix")}${acc.email || acc.label}`
          : acc.email && acc.email !== acc.label
            ? `${acc.label} (${acc.email})`
            : acc.label;
      const planSuffix = acc.planName ? ` · ${acc.planName}` : "";
      const statusSuffix = !acc.usable
        ? ` (${t("settings.agyAccountUnavailableSuffix")})`
        : "";
      opts.push({
        value: acc.id,
        label: `${baseName}${planSuffix}${statusSuffix}`,
      });
    }
    if (draft.agyAccount && !opts.some((o) => o.value === draft.agyAccount)) {
      opts.push({ value: draft.agyAccount, label: draft.agyAccount });
    }
    return opts;
  }, [agyAccounts, agyDefaultAccountId, draft.agyAccount, t]);

  const agyQuickModelOptions = useMemo(() => {
    const opts: { label: string; value: string }[] = [
      { label: t("settings.paseoModelDefaultOption"), value: "" },
    ];
    for (const m of antigravityProvider?.models ?? []) {
      opts.push({
        value: m.id,
        label: m.isDefault
          ? `${m.label}${t("settings.paseoModelSuffixDefault")}`
          : m.label,
      });
    }
    if (
      draft.agentModel &&
      !opts.some((o) => o.value === draft.agentModel)
    ) {
      opts.push({
        value: "__custom__",
        label: t("settings.agyModelCustomOption", { model: draft.agentModel }),
      });
    }
    return opts;
  }, [antigravityProvider, draft.agentModel, t]);

  const paseoProviderOptions = useMemo(() => {
    const opts = paseoProviders.map((p) => {
      const suffix = !p.enabled
        ? t("settings.paseoProviderDisabledSuffix")
        : "";
      return {
        value: p.id,
        label: `${p.label}${suffix}`,
      };
    });
    if (
      draft.paseoProvider &&
      !opts.some((o) => o.value === draft.paseoProvider)
    ) {
      opts.unshift({
        value: draft.paseoProvider,
        label: draft.paseoProvider,
      });
    }
    if (opts.length === 0) {
      opts.push({
        value: "codex",
        label: t("settings.paseoProviderLoadingOption"),
      });
    }
    return opts;
  }, [paseoProviders, draft.paseoProvider, t]);

  const paseoModelOptions = useMemo(() => {
    const opts: { label: string; value: string }[] = [
      { label: t("settings.paseoModelDefaultOption"), value: "" },
    ];
    for (const m of selectedPaseoProvider?.models ?? []) {
      opts.push({
        value: m.id,
        label: m.isDefault
          ? `${m.label}${t("settings.paseoModelSuffixDefault")}`
          : m.label,
      });
    }
    if (draft.paseoModel && !opts.some((o) => o.value === draft.paseoModel)) {
      opts.push({ value: draft.paseoModel, label: draft.paseoModel });
    }
    return opts;
  }, [selectedPaseoProvider, draft.paseoModel, t]);

  const selectedPaseoModel = useMemo(
    () =>
      selectedPaseoProvider?.models.find(
        (m) => m.id === draft.paseoModel || (!draft.paseoModel && m.isDefault),
      ) ?? null,
    [selectedPaseoProvider, draft.paseoModel],
  );

  const selectedPaseoModelSupportsReasoning = useMemo(() => {
    if (!selectedPaseoProvider?.supportsReasoning) return false;
    const providerDeclaresThinking = selectedPaseoProvider.models.some(
      (m) => m.thinkingOptions.length > 0,
    );
    if (!providerDeclaresThinking || !selectedPaseoModel) return true;
    return selectedPaseoModel.thinkingOptions.length > 0;
  }, [selectedPaseoProvider, selectedPaseoModel]);

  const paseoReasoningOptions = useMemo(() => {
    const validIds = new Set(["low", "medium", "high", "xhigh", "max"]);
    const dynamic = (selectedPaseoModel?.thinkingOptions ?? []).filter((tOpt) =>
      validIds.has(tOpt.id.toLowerCase()),
    );
    if (dynamic.length === 0) return reasoningOptions;
    return [
      { label: t("settings.reasoningDefault"), value: "" as ReasoningEffort },
      ...dynamic.map((tOpt) => ({
        label: tOpt.label,
        value: tOpt.id.toLowerCase() as ReasoningEffort,
      })),
    ];
  }, [selectedPaseoModel, reasoningOptions, t]);

  const agentReasoningOptions = useMemo(() => {
    if (draft.agentPreset !== "agy" || !antigravityProvider) {
      return reasoningOptions;
    }
    const validIds = new Set(["low", "medium", "high", "xhigh", "max"]);
    const matched = antigravityProvider.models.find(
      (m) => m.id === draft.agentModel || (!draft.agentModel && m.isDefault),
    );
    const dynamic = (matched?.thinkingOptions ?? []).filter((tOpt) =>
      validIds.has(tOpt.id.toLowerCase()),
    );
    if (dynamic.length === 0) return reasoningOptions;
    return [
      { label: t("settings.reasoningDefault"), value: "" as ReasoningEffort },
      ...dynamic.map((tOpt) => ({
        label: tOpt.label,
        value: tOpt.id.toLowerCase() as ReasoningEffort,
      })),
    ];
  }, [draft.agentPreset, draft.agentModel, antigravityProvider, reasoningOptions, t]);

  const syncMutation = useMutation({
    mutationFn: (values: RepoWikiSettingsValues) =>
      syncConfig({ settings: values }),
    onSuccess: (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        void inspectQuery.refetch();
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const updateDraft = <K extends keyof RepoWikiSettingsValues>(
    key: K,
    value: RepoWikiSettingsValues[K],
  ) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  };

  const handlePresetChange = (preset: ProviderPreset) => {
    const defaults = PROVIDER_PRESET_DEFAULTS[preset];
    setDraft((prev) => ({
      ...prev,
      providerPreset: preset,
      protocol: defaults.protocol,
      baseUrl: defaults.baseUrl || prev.baseUrl,
      model: defaults.model || prev.model,
      apiKeyEnv: defaults.apiKeyEnv || prev.apiKeyEnv,
    }));
    if (defaults.baseUrl) baseUrlRef.current?.replaceText(defaults.baseUrl);
    if (defaults.model) modelRef.current?.replaceText(defaults.model);
    if (defaults.apiKeyEnv)
      apiKeyEnvRef.current?.replaceText(defaults.apiKeyEnv);
    setDirty(true);
  };

  const handleSave = async () => {
    if (settingsState.status !== "ready") return;
    const parsed = repowikiSettingsSchema.safeParse(draft);
    if (!parsed.success) {
      toast.error(
        parsed.error.issues[0]?.message ?? t("settings.invalidConfig"),
      );
      return;
    }
    const ok = await settingsState.save(parsed.data, settingsState.revision);
    if (!ok) {
      toast.error(settingsState.saveError || t("settings.saveFailed"));
      return;
    }
    setDirty(false);
    if (
      parsed.data.syncToRwikiConfig &&
      parsed.data.executorMode !== "rwiki-config"
    ) {
      syncMutation.mutate(parsed.data);
    } else {
      toast.show(t("settings.savedToast"), { variant: "success" });
      void inspectQuery.refetch();
    }
  };

  if (
    settingsState.status === "loading" ||
    (settingsState.status === "ready" && hydratedRevision === null)
  ) {
    return <Loading />;
  }

  if (settingsState.status === "error") {
    return (
      <View style={{ padding: 20, gap: 10 }}>
        <Text style={{ color: theme.colors.statusDanger, fontWeight: "600" }}>
          {t("settings.loadFailed", { error: settingsState.error })}
        </Text>
      </View>
    );
  }

  const envInfo = inspectQuery.data;
  const latestTag = envInfo?.rwikiLatestTag || (envInfo?.rwikiLatestVersion ? `v${envInfo.rwikiLatestVersion}` : "");
  const upgradeAvailable = Boolean(envInfo?.rwikiAvailable && envInfo?.rwikiUpdateAvailable && latestTag);
  const statusHint = envInfo
    ? envInfo.rwikiAvailable
      ? upgradeAvailable
        ? t("settings.cliUpgradeHint", {
            version: envInfo.rwikiVersion,
            path: envInfo.rwikiPath,
            latest: latestTag,
          })
        : latestTag
          ? t("settings.cliDetectedWithLatest", {
              version: envInfo.rwikiVersion,
              path: envInfo.rwikiPath,
              latest: latestTag,
            })
          : t("settings.cliDetected", {
              version: envInfo.rwikiVersion,
              path: envInfo.rwikiPath,
            })
      : t("settings.cliMissingHint", {
          reason: envInfo.rawError ?? t("settings.cliMissingDefaultReason"),
        })
    : t("settings.cliCheckingHint");

  return (
    <View style={{ gap: 20 }}>
      <View key={hydratedRevision ?? "init"} style={{ gap: 20 }}>
      {/* 1. Environment & Binary */}
      <SettingsSection title={t("settings.sectionEnv")}>
        <SettingsCard>
          <SettingsRow
            label={t("settings.cliStatusLabel")}
            hint={statusHint}
            error={
              envInfo && !envInfo.rwikiAvailable
                ? t("settings.cliMissingError")
                : null
            }
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: !envInfo?.rwikiAvailable
                  ? theme.colors.statusDanger
                  : upgradeAvailable
                    ? theme.colors.statusWarning
                    : theme.colors.statusSuccess,
              }}
            >
              {!envInfo?.rwikiAvailable
                ? t("settings.cliNotInstalled")
                : upgradeAvailable
                  ? t("settings.cliUpgradeBadge", { latest: latestTag })
                  : t("settings.cliUpToDateBadge", {
                      version: envInfo.rwikiVersion,
                    })}
            </Text>
          </SettingsRow>

          <SettingsInput
            label={t("settings.rwikiPathLabel")}
            hint={t("settings.rwikiPathHint")}
            initialValue={draft.rwikiPath}
            placeholder="/Users/you/.local/bin/rwiki"
            onChangeText={(text) => updateDraft("rwikiPath", text)}
          />

          <SettingsRow
            label={t("settings.configPathLabel")}
            hint={
              envInfo?.configPath
                ? `${envInfo.configPath}${
                    envInfo.defaultExecutor
                      ? t("settings.configPathDefaultExec", {
                          executor: envInfo.defaultExecutor,
                        })
                      : ""
                  }`
                : t("settings.configPathPending")
            }
          />

          <SettingsAction
            label={
              upgradeAvailable
                ? t("settings.installUpgradeLabel", { latest: latestTag })
                : envInfo?.rwikiAvailable
                  ? t("settings.installUpdateLabel")
                  : t("settings.installNewLabel")
            }
            hint={
              envInfo?.rwikiAvailable
                ? t("settings.installUpdateHint")
                : t("settings.installNewHint")
            }
            actionLabel={
              installMutation.isPending
                ? t("settings.installingAction")
                : upgradeAvailable
                  ? t("settings.installUpgradeAction", { latest: latestTag })
                  : envInfo?.rwikiAvailable
                    ? t("settings.installLatestAction")
                    : t("settings.installOneClickAction")
            }
            disabled={installMutation.isPending}
            onPress={() => setReleaseConfirmOpen(true)}
          />

          <SettingsAction
            label={t("settings.installGoLabel")}
            hint={t("settings.installGoHint")}
            actionLabel={
              installMutation.isPending
                ? t("settings.installingAction")
                : t("settings.installGoAction")
            }
            disabled={installMutation.isPending}
            onPress={() => setGoConfirmOpen(true)}
          />

          <SettingsAction
            label={t("settings.envCheckLabel")}
            hint={t("settings.envCheckHint")}
            actionLabel={
              inspectQuery.isFetching
                ? t("settings.checkingAction")
                : t("settings.recheckAction")
            }
            disabled={inspectQuery.isFetching}
            onPress={() => setForceCheckSeq((n) => n + 1)}
          />
        </SettingsCard>
      </SettingsSection>

      {/* 2. Provider / Executor Configuration */}
      <SettingsSection title={t("settings.sectionProvider")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.executorModeLabel")}
            hint={t("settings.executorModeHint")}
            value={draft.executorMode}
            options={executorModeOptions}
            onValueChange={(value) => updateDraft("executorMode", value)}
          />

          {draft.executorMode !== "rwiki-config" && (
            <SettingsInput
              label={t("settings.profileNameLabel")}
              hint={t("settings.profileNameHint")}
              initialValue={draft.profileName}
              placeholder="paseo-default"
              onChangeText={(text) => updateDraft("profileName", text)}
            />
          )}

          {draft.executorMode === "paseo" && (
            <>
              <SettingsSelect
                label={t("settings.paseoProviderLabel")}
                hint={
                  paseoProvidersQuery.isFetching
                    ? t("settings.paseoProvidersLoading")
                    : selectedPaseoProvider && !selectedPaseoProvider.rwikiPreset
                      ? t("settings.paseoProviderUnsupportedHint", {
                          label: selectedPaseoProvider.label,
                        })
                      : selectedPaseoProvider?.rwikiPreset
                        ? t("settings.paseoProviderMappedHint", {
                            label: selectedPaseoProvider.label,
                            preset: selectedPaseoProvider.rwikiPreset,
                          })
                        : t("settings.paseoProviderHint")
                }
                error={
                  selectedPaseoProvider && !selectedPaseoProvider.rwikiPreset
                    ? t("settings.paseoProviderUnsupportedError")
                    : (paseoProvidersQuery.data?.error ?? null)
                }
                value={draft.paseoProvider}
                options={paseoProviderOptions}
                onValueChange={(value) => {
                  setDraft((prev) => ({
                    ...prev,
                    paseoProvider: value,
                    paseoModel: "",
                    paseoReasoningEffort: "",
                  }));
                  setDirty(true);
                }}
              />

              {selectedPaseoProvider?.rwikiPreset === "agy" &&
                (agyAccounts.length > 0 || Boolean(draft.agyAccount)) && (
                  <SettingsSelect
                    label={t("settings.agyAccountLabel")}
                    hint={t("settings.agyAccountHint")}
                    value={draft.agyAccount}
                    options={agyAccountOptions}
                    onValueChange={(value) => updateDraft("agyAccount", value)}
                  />
                )}

              {selectedPaseoProvider?.supportsModel ? (
                <SettingsSelect
                  label={t("settings.paseoModelLabel")}
                  hint={t("settings.paseoModelHint")}
                  value={draft.paseoModel}
                  options={paseoModelOptions}
                  onValueChange={(value) => {
                    const nextModel = selectedPaseoProvider.models.find(
                      (m) => m.id === value || (!value && m.isDefault),
                    );
                    const allowedEfforts = new Set(
                      (nextModel?.thinkingOptions ?? []).map((o) =>
                        o.id.toLowerCase(),
                      ),
                    );
                    setDraft((prev) => {
                      const keepEffort =
                        !prev.paseoReasoningEffort ||
                        allowedEfforts.size === 0 ||
                        allowedEfforts.has(prev.paseoReasoningEffort);
                      const clearForNoThinking =
                        Boolean(nextModel) &&
                        nextModel!.thinkingOptions.length === 0 &&
                        selectedPaseoProvider.models.some(
                          (m) => m.thinkingOptions.length > 0,
                        );
                      return {
                        ...prev,
                        paseoModel: value,
                        paseoReasoningEffort:
                          clearForNoThinking || !keepEffort
                            ? ""
                            : prev.paseoReasoningEffort,
                      };
                    });
                    setDirty(true);
                  }}
                />
              ) : selectedPaseoProvider?.rwikiPreset ? (
                <SettingsRow
                  label={t("settings.paseoModelAutoLabel")}
                  hint={t("settings.paseoModelAutoHint", {
                    label: selectedPaseoProvider.label,
                    preset: selectedPaseoProvider.rwikiPreset,
                  })}
                />
              ) : null}

              {selectedPaseoModelSupportsReasoning && (
                <SettingsSelect
                  label={t("settings.paseoReasoningLabel")}
                  hint={t("settings.paseoReasoningHint")}
                  value={draft.paseoReasoningEffort}
                  options={paseoReasoningOptions}
                  onValueChange={(value) =>
                    updateDraft("paseoReasoningEffort", value)
                  }
                />
              )}

              <SettingsAction
                label={t("settings.syncProvidersLabel")}
                hint={t("settings.syncProvidersHint")}
                actionLabel={
                  paseoProvidersQuery.isFetching
                    ? t("settings.syncingAction")
                    : t("settings.refreshProvidersAction")
                }
                disabled={paseoProvidersQuery.isFetching}
                onPress={() => void paseoProvidersQuery.refetch()}
              />
            </>
          )}

          {draft.executorMode === "api" && (
            <>
              <SettingsSelect
                label={t("settings.apiPresetLabel")}
                hint={t("settings.apiPresetHint")}
                value={draft.providerPreset}
                options={providerPresetOptions}
                onValueChange={handlePresetChange}
              />

              <SettingsSelect
                label={t("settings.protocolLabel")}
                hint={t("settings.protocolHint")}
                value={draft.protocol}
                options={PROTOCOL_OPTIONS}
                onValueChange={(value) => updateDraft("protocol", value)}
              />

              <SettingsInput
                ref={baseUrlRef}
                label={t("settings.baseUrlLabel")}
                hint={t("settings.baseUrlHint")}
                initialValue={draft.baseUrl}
                placeholder="https://api.deepseek.com/v1"
                onChangeText={(text) => updateDraft("baseUrl", text)}
              />

              <SettingsInput
                ref={modelRef}
                label={t("settings.modelLabel")}
                hint={t("settings.modelHint")}
                initialValue={draft.model}
                placeholder="deepseek-chat"
                onChangeText={(text) => updateDraft("model", text)}
              />

              <SettingsInput
                ref={apiKeyEnvRef}
                label={t("settings.apiKeyEnvLabel")}
                hint={t("settings.apiKeyEnvHint")}
                initialValue={draft.apiKeyEnv}
                placeholder="DEEPSEEK_API_KEY"
                onChangeText={(text) => updateDraft("apiKeyEnv", text)}
              />

              <SettingsInput
                label={t("settings.apiKeyLabel")}
                hint={t("settings.apiKeyHint")}
                initialValue={draft.apiKey}
                placeholder="sk-..."
                secureTextEntry
                onChangeText={(text) => updateDraft("apiKey", text)}
              />

              <SettingsSelect
                label={t("settings.reasoningLabel")}
                hint={t("settings.reasoningHint")}
                value={draft.reasoningEffort}
                options={reasoningOptions}
                onValueChange={(value) => updateDraft("reasoningEffort", value)}
              />

              <SettingsInput
                label={t("settings.maxOutputTokensLabel")}
                initialValue={String(draft.maxOutputTokens)}
                placeholder="0"
                onChangeText={(text) =>
                  updateDraft("maxOutputTokens", parseIntSafe(text, 0, 0))
                }
              />
            </>
          )}

          {draft.executorMode === "agent" && (
            <>
              <SettingsSelect
                label={t("settings.agentPresetLabel")}
                hint={
                  envInfo?.detectedAgents.length
                    ? t("settings.agentDetectedHint", {
                        agents:
                          envInfo.detectedAgents
                            .filter((a) => a.available === "on PATH")
                            .map((a) => a.name)
                            .join(", ") || t("settings.agentNone"),
                      })
                    : t("settings.agentReuseAuthHint")
                }
                value={draft.agentPreset}
                options={AGENT_PRESET_OPTIONS}
                onValueChange={(value) => updateDraft("agentPreset", value)}
              />

              {draft.agentPreset === "agy" &&
                (agyAccounts.length > 0 || Boolean(draft.agyAccount)) && (
                  <SettingsSelect
                    label={t("settings.agyAccountLabel")}
                    hint={t("settings.agyAccountHint")}
                    value={draft.agyAccount}
                    options={agyAccountOptions}
                    onValueChange={(value) => updateDraft("agyAccount", value)}
                  />
                )}

              {draft.agentPreset === "agy" &&
                (antigravityProvider?.models.length ?? 0) > 0 && (
                  <SettingsSelect
                    label={t("settings.agyQuickModelLabel")}
                    hint={t("settings.agyQuickModelHint")}
                    value={
                      agyQuickModelOptions.some(
                        (o) => o.value === draft.agentModel,
                      )
                        ? draft.agentModel
                        : "__custom__"
                    }
                    options={agyQuickModelOptions}
                    onValueChange={(value) => {
                      if (value === "__custom__") return;
                      updateDraft("agentModel", value);
                      agentModelRef.current?.replaceText(value);
                    }}
                  />
                )}

              <SettingsInput
                ref={agentModelRef}
                label={t("settings.agentModelLabel")}
                hint={t("settings.agentModelHint")}
                initialValue={draft.agentModel}
                placeholder={t("settings.agentModelPlaceholder")}
                onChangeText={(text) => updateDraft("agentModel", text)}
              />

              {(draft.agentPreset === "codex" ||
                draft.agentPreset === "omp") && (
                <SettingsInput
                  label={t("settings.agentProfileLabel")}
                  hint={t("settings.agentProfileHint")}
                  initialValue={draft.agentProfile}
                  placeholder={t("settings.agentModelPlaceholder")}
                  onChangeText={(text) => updateDraft("agentProfile", text)}
                />
              )}

              {(draft.agentPreset === "codex" ||
                draft.agentPreset === "omp" ||
                draft.agentPreset === "agy") && (
                <SettingsSelect
                  label={t("settings.agentReasoningLabel")}
                  value={draft.agentReasoningEffort}
                  options={agentReasoningOptions}
                  onValueChange={(value) =>
                    updateDraft("agentReasoningEffort", value)
                  }
                />
              )}
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 2.5 Context Window & New-Input Caps (Cache Optimization) */}
      <SettingsSection title={t("settings.sectionContext")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.contextTokensLabel")}
            hint={t("settings.contextTokensHint")}
            value={
              CONTEXT_TOKEN_PRESET_VALUES.has(String(draft.contextTokens))
                ? String(draft.contextTokens)
                : "custom"
            }
            options={contextTokenPresetOptions}
            onValueChange={(value) => {
              if (value === "custom") {
                const next =
                  draft.contextTokens > 0 ? draft.contextTokens : 96000;
                updateDraft("contextTokens", next);
                setContextInputRev((r) => r + 1);
                return;
              }
              const parsed = parseIntSafe(value, 0, 0, 1000000);
              updateDraft("contextTokens", parsed);
              setContextInputRev((r) => r + 1);
            }}
          />

          <SettingsInput
            key={`ctx-${contextInputRev}`}
            label={t("settings.customContextLabel")}
            hint={t("settings.customContextHint")}
            initialValue={String(draft.contextTokens)}
            placeholder="0"
            onChangeText={(text) =>
              updateDraft("contextTokens", parseIntSafe(text, 0, 0, 1000000))
            }
          />

          <SettingsSelect
            label={t("settings.maxReadLinesLabel")}
            hint={t("settings.maxReadLinesHint")}
            value={
              maxReadLinesOptions.some(
                (o) => o.value === String(draft.maxReadLines),
              )
                ? String(draft.maxReadLines)
                : "150"
            }
            options={maxReadLinesOptions}
            onValueChange={(value) =>
              updateDraft("maxReadLines", parseIntSafe(value, 150, 40, 400))
            }
          />

          <SettingsSelect
            label={t("settings.maxToolBytesLabel")}
            hint={t("settings.maxToolBytesHint")}
            value={
              maxToolBytesOptions.some(
                (o) => o.value === String(draft.maxToolBytes),
              )
                ? String(draft.maxToolBytes)
                : "12288"
            }
            options={maxToolBytesOptions}
            onValueChange={(value) =>
              updateDraft("maxToolBytes", parseIntSafe(value, 12288, 4096, 65536))
            }
          />
        </SettingsCard>
      </SettingsSection>

      {/* 3. Budgets, Sync & UI */}
      <SettingsSection title={t("settings.sectionBudgets")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.defaultLangLabel")}
            hint={t("settings.defaultLangHint")}
            value={draft.defaultLanguage}
            options={languageOptions}
            onValueChange={(value) => updateDraft("defaultLanguage", value)}
          />

          <SettingsInput
            label={t("settings.concurrencyLabel")}
            hint={t("settings.concurrencyHint")}
            initialValue={String(draft.concurrency)}
            placeholder="2"
            onChangeText={(text) =>
              updateDraft("concurrency", parseIntSafe(text, 2, 1, 16))
            }
          />

          <SettingsInput
            label={t("settings.maxRequestsLabel")}
            initialValue={String(draft.maxRequests)}
            placeholder="0"
            onChangeText={(text) =>
              updateDraft("maxRequests", parseIntSafe(text, 0, -1))
            }
          />

          <SettingsInput
            label={t("settings.maxTokensLabel")}
            initialValue={String(draft.maxTokens)}
            placeholder="0"
            onChangeText={(text) =>
              updateDraft("maxTokens", parseIntSafe(text, 0, -1))
            }
          />

          <SettingsInput
            label={t("settings.timeoutLabel")}
            hint={t("settings.timeoutHint")}
            initialValue={String(draft.timeoutSeconds)}
            placeholder="0"
            onChangeText={(text) =>
              updateDraft("timeoutSeconds", parseIntSafe(text, 0, 0, 86400))
            }
          />

          <SettingsSwitch
            label={t("settings.syncConfigLabel")}
            hint={t("settings.syncConfigHint")}
            value={draft.syncToRwikiConfig}
            onValueChange={(value) => updateDraft("syncToRwikiConfig", value)}
          />

          <SettingsSwitch
            label={t("settings.agentCitationLabel")}
            hint={t("settings.agentCitationHint")}
            value={draft.agentCitationEnabled}
            onValueChange={(value) => updateDraft("agentCitationEnabled", value)}
          />
        </SettingsCard>
      </SettingsSection>

      {/* 4. Save & Sidebar View Guide */}
      <SettingsSection title={t("settings.sectionSave")}>
        <SettingsCard>
          <SettingsAction
            label={
              dirty ? t("settings.unsavedLabel") : t("settings.syncedLabel")
            }
            hint={t("settings.saveHint")}
            actionLabel={
              settingsState.saving || syncMutation.isPending
                ? t("settings.savingAction")
                : t("settings.saveAction")
            }
            disabled={settingsState.saving || syncMutation.isPending}
            onPress={() => void handleSave()}
          />

          <SettingsRow
            label={t("settings.sidebarGuideLabel")}
            hint={t("settings.sidebarGuideHint")}
          />
        </SettingsCard>
      </SettingsSection>
      </View>

      {/* Separate explicit confirmation modal before running `go install` */}
      <Modal
        title={t("settings.installGoModalTitle")}
        open={goConfirmOpen}
        onOpenChange={setGoConfirmOpen}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Text
              style={{
                fontSize: 12.5,
                color: theme.colors.foregroundMuted,
                lineHeight: 18,
              }}
            >
              {t("settings.installGoModalNotice")}
            </Text>

            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 8,
              }}
            >
              <View style={{ gap: 2 }}>
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {t("settings.installGoSourceLabel")}
                </Text>
                <Text
                  selectable
                  style={{
                    fontSize: 12.5,
                    fontFamily: "monospace",
                    color: theme.colors.foreground,
                  }}
                >
                  https://github.com/edynasty/RepoWiki
                </Text>
              </View>

              <View style={{ gap: 2 }}>
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {t("settings.installGoCommandLabel")}
                </Text>
                <Text
                  selectable
                  style={{
                    fontSize: 12,
                    fontFamily: "monospace",
                    color: theme.colors.accent,
                  }}
                >
                  go install github.com/edynasty/RepoWiki/cmd/rwiki@latest
                </Text>
              </View>
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: 8,
                paddingTop: 4,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("settings.installGoCancel")}
                onPress={() => setGoConfirmOpen(false)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Text style={{ fontSize: 12.5, color: theme.colors.foreground }}>
                  {t("settings.installGoCancel")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("settings.installGoConfirm")}
                disabled={installMutation.isPending}
                onPress={() => {
                  setGoConfirmOpen(false);
                  installMutation.mutate("go");
                }}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: installMutation.isPending ? 0.5 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {t("settings.installGoConfirm")}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
      <InstallRwikiConfirmModal
        open={releaseConfirmOpen}
        onOpenChange={setReleaseConfirmOpen}
        theme={theme}
        pending={installMutation.isPending}
        isUpdate={Boolean(envInfo?.rwikiAvailable)}
        currentVersion={envInfo?.rwikiVersion}
        latestVersion={envInfo?.rwikiLatestTag || envInfo?.rwikiLatestVersion}
        targetPath={envInfo?.rwikiAvailable ? envInfo.rwikiPath : undefined}
        onConfirm={() => installMutation.mutate("release")}
      />
    </View>
  );
}
