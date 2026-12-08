export function isMacOS(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform) || /mac os x/i.test(navigator.userAgent);
}

export function isWindows(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ?? navigator.platform ?? "";
  return /win/i.test(platform) || /windows/i.test(navigator.userAgent);
}

export function formatShortcutForPlatform(text: string): string {
  if (isMacOS()) return text;
  return text
    .replaceAll("⇧⌘", "Ctrl+Shift+")
    .replaceAll("⌘", "Ctrl+");
}

export function defaultKubectlPlaceholder(): string {
  if (isWindows()) {
    return "C:\\Program Files\\Docker\\Docker\\resources\\bin\\kubectl.exe";
  }
  if (isMacOS()) {
    return "/opt/homebrew/bin/kubectl";
  }
  return "/usr/local/bin/kubectl";
}
