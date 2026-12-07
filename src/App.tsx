import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { CommandPalette } from "./components/CommandPalette/CommandPalette";
import { EnvBanner } from "./components/EnvBanner/EnvBanner";
import { PodsView } from "./components/Overview/PodsView";
import { PortForwardsView } from "./components/Overview/PortForwardsView";
import { WorkloadsView } from "./components/Overview/WorkloadsView";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { ServiceWorkbench } from "./components/Workbench/ServiceWorkbench";
import { useAppStore } from "./stores/appStore";

function readScrollTop(): number {
  let current = 0;
  window.dispatchEvent(
    new CustomEvent("podecho://get-scroll-top", {
      detail: (val: number) => {
        current = val;
      },
    }),
  );
  return current;
}

export function App() {
  const {
    envStatus,
    loadingContexts,
    sidebarCollapsed,
    activeNav,
    initialize,
    updateKubectlPath,
    toggleSidebar,
    setCommandPaletteOpen,
    goBackToOverview,
    closeTab,
    switchTabByIndex,
  } = useAppStore();

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();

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
          goBackToOverview(readScrollTop());
        }
      } else if (key >= "1" && key <= "9") {
        e.preventDefault();
        const idx = key === "9" ? 999 : Number(key) - 1;
        void switchTabByIndex(idx, readScrollTop());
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
    window.addEventListener("keydown", handleKeyDown);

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
    ]).then((fns) => {
      unlisteners.push(...fns);
    });

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      for (const fn of unlisteners) fn();
    };
  }, [
    setCommandPaletteOpen,
    toggleSidebar,
    goBackToOverview,
    closeTab,
    switchTabByIndex,
  ]);

  if (envStatus && !envStatus.ok) {
    return (
      <main className="flex h-full flex-col bg-[var(--bg-window)] p-6">
        <div data-tauri-drag-region className="h-8 shrink-0" />
        <EnvBanner status={envStatus} onSavePath={updateKubectlPath} />
      </main>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-window)]">
      {loadingContexts && !envStatus ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
          正在初始化 PodEcho...
        </div>
      ) : (
        <>
          {!sidebarCollapsed && <Sidebar />}
          {activeNav === "workloads" && <WorkloadsView />}
          {activeNav === "pods" && <PodsView />}
          {activeNav === "port_forwards" && <PortForwardsView />}
          {activeNav === "session" && <ServiceWorkbench />}
          <CommandPalette />
        </>
      )}
    </div>
  );
}

export default App;
