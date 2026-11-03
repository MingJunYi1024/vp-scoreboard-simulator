(function () {
  var theme = "light";
  try {
    var query = new URLSearchParams(window.location.search).get("theme");
    if (query === "light" || query === "dark") {
      theme = query;
      localStorage.setItem("vp-theme", theme);
    } else {
      var stored = localStorage.getItem("vp-theme");
      if (stored === "light" || stored === "dark") theme = stored;
    }
  } catch (error) {
    // localStorage 不可用时仍使用浅色默认值。
  }
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0d1117" : "#ffffff");
})();
