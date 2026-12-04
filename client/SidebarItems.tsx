import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

/** Left-sidebar bottom "Repo Wiki" entry (always visible in default sidebar, opens Project Lobby). */
export function WikiSidebarItem({
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="BookOpen"
      label="Repo Wiki"
      active={currentScreen?.screenId === "wiki"}
      onPress={() => openScreen({ screenId: "wiki" })}
    />
  );
}
