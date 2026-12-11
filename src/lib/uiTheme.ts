export type UiTheme = "light" | "dark";

const UI_THEME_KEY = "bookdesk.ui.theme";

export function loadUiTheme(): UiTheme {
  try {
    const raw = window.localStorage.getItem(UI_THEME_KEY);
    return raw === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function saveUiTheme(theme: UiTheme): void {
  try {
    window.localStorage.setItem(UI_THEME_KEY, theme);
  } catch {
    /* 测试或无 storage 环境忽略 */
  }
}

export function applyUiTheme(theme: UiTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
}
