function themeInit(storageKey, colors, defaultTheme) {
  var chosen = null;

  try {
    chosen = localStorage.getItem(storageKey);
  } catch {
    chosen = null;
  }

  var theme = chosen === "dark" || chosen === "light" ? chosen : defaultTheme;
  var dark = theme === "dark";

  document.documentElement.classList.toggle("dark", dark);

  var metas = document.querySelectorAll('meta[name="theme-color"]');

  for (var index = 0; index < metas.length; index++) {
    metas[index].setAttribute("content", dark ? colors.dark : colors.light);
  }
}
