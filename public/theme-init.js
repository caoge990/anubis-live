(function () {
  "use strict";

  var KEY = "anubis-live-theme";
  var root = document.documentElement;
  function normalize(value) {
    if (value === "light") return "light";
    if (value === "tech" || value === "dark") return "tech";
    return null;
  }
  try {
    var requested = normalize(new URLSearchParams(window.location.search).get("theme"));
    if (requested) {
      localStorage.setItem(KEY, requested);
      root.dataset.theme = requested;
      return;
    }
    var saved = normalize(localStorage.getItem(KEY));
    if (saved) {
      root.dataset.theme = saved;
      if (localStorage.getItem(KEY) !== saved) localStorage.setItem(KEY, saved);
    }
  } catch {
    /* localStorage may be unavailable; keep the default from the HTML. */
  }
})();
