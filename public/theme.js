(function () {
  "use strict";

  var KEY = "anubis-live-theme";
  var root = document.documentElement;
  var META_COLOR = { tech: "#030711", light: "#f4f0e6" };

  function normalize(value) {
    return value === "light" ? "light" : "tech";
  }

  function current() {
    return normalize(root.dataset.theme);
  }

  function paint(theme) {
    var next = normalize(theme);
    root.dataset.theme = next;
    var icon = next === "light" ? "☀" : "◈";
    var label = next === "light" ? "切换为科技界面" : "切换为亮色界面";
    var buttons = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < buttons.length; i += 1) {
      var button = buttons[i];
      var compact = button.dataset.themeToggle === "compact";
      button.textContent = compact ? icon : icon + (next === "light" ? " 亮色" : " 科技");
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", META_COLOR[next]);
  }

  function set(theme, options) {
    var opts = options || {};
    var next = normalize(theme);
    paint(next);
    if (opts.persist !== false) {
      try {
        localStorage.setItem(KEY, next);
      } catch {
        /* ignore storage failures */
      }
    }
    if (opts.cleanUrl !== false) {
      try {
        var url = new URL(window.location.href);
        if (url.searchParams.has("theme")) {
          url.searchParams.delete("theme");
          window.history.replaceState(
            null,
            "",
            url.pathname + (url.search || "") + url.hash,
          );
        }
      } catch {
        /* ignore history failures */
      }
    }
    document.dispatchEvent(new CustomEvent("anubis:themechange", { detail: { theme: next } }));
    return next;
  }

  function toggle() {
    return set(current() === "light" ? "tech" : "light");
  }

  document.addEventListener("click", function (event) {
    if (!event.target || !event.target.closest) return;
    if (!event.target.closest("[data-theme-toggle]")) return;
    toggle();
  });

  window.addEventListener("storage", function (event) {
    if (event.key !== KEY) return;
    if (event.newValue === "light" || event.newValue === "tech" || event.newValue === "dark") {
      paint(event.newValue);
    }
  });

  window.AnubisTheme = { key: KEY, current: current, set: set, toggle: toggle };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      paint(current());
    });
  } else {
    paint(current());
  }
})();
