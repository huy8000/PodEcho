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
    initialize,
    updateKubectlPath,
    toggleSidebar,
    setCommandPaletteOpen,
  } = useAppStore();

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("podecho://focus-search"));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("podecho://step-match", {
            detail: e.shiftKey ? -1 : 1,
          }),
        );
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    let unlisten: (() => void) | undefined;
    void listen("podecho://quick-find", () => {
      setCommandPaletteOpen(true);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (unlisten) unlisten();
    };
  }, [setCommandPaletteOpen, toggleSidebar]);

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
