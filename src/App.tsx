import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { CommandPalette } from "./components/CommandPalette/CommandPalette";
import { EnvBanner } from "./components/EnvBanner/EnvBanner";
import { LogViewer } from "./components/LogViewer/LogViewer";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { useAppStore } from "./stores/appStore";

export function App() {
  const {
    envStatus,
    loadingContexts,
    sidebarCollapsed,
    activeTabId,
    initialize,
    updateKubectlPath,
    toggleSidebar,
    setCommandPaletteOpen,
    createNewTab,
    closeTab,
    switchTabByIndex,
  } = useAppStore();

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    const readScrollTop = (): number => {
      let current = 0;
      window.dispatchEvent(
        new CustomEvent("podecho://get-scroll-top", {
          detail: (val: number) => {
            current = val;
          },
        }),
      );
      return current;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();

      if (key === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if (key === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (key === "t") {
        e.preventDefault();
        void createNewTab(readScrollTop());
      } else if (key === "w") {
        e.preventDefault();
        void closeTab(useAppStore.getState().activeTabId);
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
      listen("podecho://new-tab", () => void createNewTab(readScrollTop())),
      listen("podecho://close-tab", () =>
        void closeTab(useAppStore.getState().activeTabId),
      ),
      listen("podecho://toggle-sidebar", () => toggleSidebar()),
    ]).then((fns) => {
      unlisteners.push(...fns);
    });

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      for (const fn of unlisteners) fn();
    };
  }, [
    activeTabId,
    setCommandPaletteOpen,
    toggleSidebar,
    createNewTab,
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
          <LogViewer />
          <CommandPalette />
        </>
      )}
    </div>
  );
}

export default App;
