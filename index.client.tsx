import type {
  PluginClientContext,
  PluginScreenProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { repowikiMessages } from "./client/i18n";
import { RepoWikiSettingsScreen } from "./client/SettingsScreen";
import { WikiSidebarItem } from "./client/SidebarItems";
import { createProjectsWikiSidebarView } from "./client/SidebarView";
import { WikiView, WorkspaceWikiPanel } from "./client/WikiView";

export default function contribute(client: PluginClientContext) {
  const openSettings = () => client.openSettings("settings");

  function WikiScreen({ theme, layout, host, params }: PluginScreenProps) {
    return (
      <WikiView
        theme={theme}
        compact={layout.compact}
        hostId={host.id}
        initialRootPath={params.rootPath}
        initialProjectName={params.projectName}
        initialEntryId={params.entryId}
        onOpenSettings={openSettings}
      />
    );
  }

  function PanelWrapper({
    theme,
    layout,
    host,
    workspaceId,
  }: PluginWorkspacePanelProps) {
    return (
      <WorkspaceWikiPanel
        theme={theme}
        layout={layout}
        host={host}
        workspaceId={workspaceId}
        onOpenSettings={openSettings}
      />
    );
  }

  const ProjectsWikiSidebar = createProjectsWikiSidebarView(
    (input) => client.openScreen(input),
    (id) => client.openSettings(id),
  );

  // 1. Full-page Repo Wiki screen (Lobby when no rootPath, or Layer 2 Project Detail when deep-linked)
  client.addScreen({
    id: "wiki",
    title: (params) =>
      params.projectName ? `Repo Wiki / ${params.projectName}` : "Repo Wiki",
    Component: WikiScreen,
  });

  // 2. Custom Sidebar View: project tree with a Wiki icon button on each project row
  client.addSidebarView({
    id: "projects-wiki",
    title: repowikiMessages.message("plugin.sidebarViewTitle"),
    description: repowikiMessages.message("plugin.sidebarViewDescription"),
    Component: ProjectsWikiSidebar,
  });

  // 3. Bottom-left "Repo Wiki" entry in the default sidebar footer (opens Repo Wiki Lobby)
  client.addSidebarFooterItem({
    id: "wiki-nav",
    title: "Repo Wiki",
    Component: WikiSidebarItem,
  });

  // 4. Workspace & Explorer panel tab (always opens the parent Project's Wiki)
  client.addWorkspacePanel({
    id: "wiki-panel",
    title: "Wiki",
    icon: "BookOpen",
    locations: ["workspace", "explorer"],
    Component: PanelWrapper,
  });

  // 6. Plugin Settings Screen (Settings -> Plugins -> RepoWiki)
  client.addSettingsScreen({
    id: "settings",
    title: "RepoWiki",
    icon: "BookOpen",
    Component: RepoWikiSettingsScreen,
  });

  // 7. Command Center actions
  client.addCommandCenterItem({
    id: "open-wiki",
    title: repowikiMessages.message("plugin.cmdOpenWiki"),
    icon: "BookOpen",
    keywords: ["wiki", "repowiki", "rwiki", "knowledge", "docs"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "wiki" });
    },
  });

  client.addCommandCenterItem({
    id: "open-workspace-wiki",
    title: repowikiMessages.message("plugin.cmdOpenWorkspaceWiki"),
    icon: "BookOpen",
    keywords: ["wiki", "repowiki", "rwiki", "panel"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("wiki-panel");
    },
  });

  client.addCommandCenterItem({
    id: "open-wiki-settings",
    title: repowikiMessages.message("plugin.cmdOpenSettings"),
    icon: "Settings",
    keywords: ["wiki", "repowiki", "provider", "model", "settings"],
    context: "global",
    onSelect({ openSettings: open }) {
      open("settings");
    },
  });

  // 8. Slash command /wiki inside any workspace composer
  client.addSlashCommand({
    name: "wiki",
    description: repowikiMessages.message("plugin.slashDescription"),
    argumentHint: "[entry-id]",
    context: "workspace",
    onSubmit({ workspace, args, openScreen, openPanel }) {
      const entryId = args.trim();
      if (entryId) {
        openScreen({
          screenId: "wiki",
          params: {
            rootPath: workspace.projectRootPath || workspace.directory,
            projectName: workspace.projectDisplayName || workspace.name,
            entryId,
          },
        });
      } else {
        openPanel("wiki-panel");
      }
    },
  });

  return () => {};
}
