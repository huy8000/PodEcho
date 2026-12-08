import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { ClusterConfigDialog } from "./components/Clusters/ClusterConfigDialog";
import { ClustersHomeView } from "./components/Clusters/ClustersHomeView";
import { CommandPalette } from "./components/CommandPalette/CommandPalette";
import { EnvBanner } from "./components/EnvBanner/EnvBanner";
import { RestartConfirmDialog } from "./components/Inspector/RestartConfirmDialog";
import { NetworkTopologyView } from "./components/Overview/NetworkTopologyView";
import { PortForwardsView } from "./components/Overview/PortForwardsView";
import { ResourcesView } from "./components/Overview/ResourcesView";
import { ServicesView } from "./components/Overview/ServicesView";
import { SettingsDialog } from "./components/Settings/SettingsDialog";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { UpdateDialog } from "./components/Update/UpdateDialog";
import { UpdateToast } from "./components/Update/UpdateToast";
import { HoverTooltip } from "./components/ui/HoverTooltip";
import { ServiceWorkbench } from "./components/Workbench/ServiceWorkbench";
import { useI18n } from "./i18n";
import { useAppStore } from "./stores/appStore";
import { applyThemeMode, useSettingsStore } from "./stores/settingsStore";
import { useUpdaterStore } from "./stores/updaterStore";
import { isMacOS } from "./utils/platform";

import { requestCurrentScrollTop } from "./components/Workbench/logScroll";

export function App() {
  const { t, locale } = useI18n();
  const themeMode = useSettingsStore((s) => s.themeMode);
  const openSettings = useSettingsStore((s) => s.openSettings);
  const {
    envStatus,
    loadingContexts,
    appScreen,
    selectedContext,
    preferences,
    sidebarCollapsed,
    activeNav,
    initialize,
    updateKubectlPath,
    toggleSidebar,
    setCommandPaletteOpen,
    goBackInWorkbench,
    closeTab,
    switchTabByIndex,
  } = useAppStore();

  useEffect(() => {
    void initialize();
    void useUpdaterStore.getState().initAppVersion();
    const timer = window.setTimeout(() => {
      if (useSettingsStore.getState().autoCheckUpdates) {
        void useUpdaterStore.getState().checkForUpdates({
          silent: true,
          openDialogOnResult: false,
        });
      }
    }, 4000);
    const interval = window.setInterval(
      () => {
        if (useSettingsStore.getState().autoCheckUpdates) {
          void useUpdaterStore.getState().checkForUpdates({
            silent: true,
            openDialogOnResult: false,
          });
        }
      },
      4 * 60 * 60 * 1000,
    );
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [initialize]);

  useEffect(() => {
    applyThemeMode(themeMode);
    if (themeMode !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyThemeMode("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themeMode]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      if (e.ctrlKey && !e.metaKey && targetEl?.closest(".xterm")) {
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || useAppStore.getState().switchingKubeconfig) return;
      const key = e.key.toLowerCase();

      if (e.key === ",") {
        e.preventDefault();
        openSettings();
        return;
      }

      if (useAppStore.getState().appScreen !== "workspace") return;

      if (key === "k" || key === "t") {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if (key === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (key === "w") {
        const st = useAppStore.getState();
        if (st.activeNav === "session" && st.activeTabId) {
          e.preventDefault();
          void closeTab(st.activeTabId);
        }
      } else if (e.key === "[") {
        const st = useAppStore.getState();
        if (st.activeNav === "session") {
          e.preventDefault();
          goBackInWorkbench(requestCurrentScrollTop());
        }
      } else if (key >= "1" && key <= "9") {
        e.preventDefault();
        const idx = key === "9" ? 999 : Number(key) - 1;
        void switchTabByIndex(idx, requestCurrentScrollTop());
      } else if (key === "f") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("podecho://focus-search"));
      } else if (key === "g") {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("podecho://step-match", {
            detail: e.shiftKey ? -1 : 1,
          }),
        );
      }
    };
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("contextmenu", handleContextMenu);

    const unlisteners: Array<() => void> = [];
    void Promise.all([
      listen("podecho://quick-find", () => setCommandPaletteOpen(true)),
      listen("podecho://new-tab", () => setCommandPaletteOpen(true)),
      listen("podecho://close-tab", () => {
        const st = useAppStore.getState();
        if (st.activeNav === "session" && st.activeTabId) {
          void closeTab(st.activeTabId);
        }
      }),
      listen("podecho://toggle-sidebar", () => toggleSidebar()),
      listen("podecho://check-update", () =>
        void useUpdaterStore.getState().checkForUpdates({
          silent: false,
          openDialogOnResult: true,
        }),
      ),
    ]).then((fns) => {
      unlisteners.push(...fns);
    });

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("contextmenu", handleContextMenu);
      for (const fn of unlisteners) fn();
    };
  }, [
    setCommandPaletteOpen,
    openSettings,
    toggleSidebar,
    goBackInWorkbench,
    closeTab,
    switchTabByIndex,
  ]);

  if (envStatus && !envStatus.ok) {
    return (
      <main className="flex h-full flex-col bg-[var(--bg-window)] p-6">
        {isMacOS() && <div data-tauri-drag-region className="h-8 shrink-0" />}
        <EnvBanner status={envStatus} onSavePath={updateKubectlPath} />
        <SettingsDialog />
        <UpdateDialog />
        <UpdateToast />
      </main>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-window)]">
      {loadingContexts && !envStatus ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
          {t("app.initializing")}
        </div>
      ) : appScreen === "home" ? (
        <>
          <ClustersHomeView />
          <HoverTooltip />
        </>
      ) : (
        <>
          {!sidebarCollapsed && <Sidebar />}
          {loadingContexts && !selectedContext ? (
            <div role="status" className="flex flex-1 items-center justify-center text-xs text-[var(--text-secondary)]">
              {t("kubeconfig.loadingWorkspace")}
            </div>
          ) : (
            <>
              {activeNav === "services" && <ServicesView key={preferences?.activeKubeconfigId ?? "none"} />}
              {activeNav === "network" && <NetworkTopologyView />}
              {activeNav === "resources" && <ResourcesView />}
              {activeNav === "port_forwards" && <PortForwardsView />}
              {activeNav === "session" && <ServiceWorkbench />}
              <CommandPalette />
              <RestartConfirmDialog />
            </>
          )}
          <HoverTooltip />
        </>
      )}
      <SettingsDialog />
      <ClusterConfigDialog />
      <UpdateDialog />
      <UpdateToast />
    </div>
  );
}

export default App;
