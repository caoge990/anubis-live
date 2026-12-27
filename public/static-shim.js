(function () {
  "use strict";

  var config = window.ANUBIS_STATIC;
  if (!config) return;

  var base = String(config.base || "/");
  if (base.charAt(0) !== "/") base = "/" + base;
  if (base.charAt(base.length - 1) !== "/") base += "/";

  var page = document.documentElement.getAttribute("data-static-page") || "";
  var search = window.location.search || "";
  var params = null;
  try {
    params = new URLSearchParams(search);
  } catch {
    params = null;
  }

  // The original server redirects mobile browsers from "/" to "/mobile".
  // Reproduce that on GitHub Pages, while keeping the desktop URL intact.
  var isMobileUa = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
  var atRoot =
    window.location.pathname === base || window.location.pathname === base + "index.html";
  if (page === "desktop" && isMobileUa && atRoot && !(params && params.has("desktop"))) {
    window.location.replace(base + "mobile/" + search + (window.location.hash || ""));
    return;
  }

  // GitHub Pages is static: there is no SSE endpoint. Use the existing
  // polling snapshot mode instead of making a doomed /api/stream request.
  try {
    var currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.get("poll") !== "1") {
      currentUrl.searchParams.set("poll", "1");
      window.history.replaceState(null, "", currentUrl.pathname + currentUrl.search + currentUrl.hash);
    }
  } catch {
    /* ignore URL/history failures */
  }

  if (typeof window.fetch === "function") {
    var realFetch = window.fetch.bind(window);
    var endpointFiles = {
      "/api/snapshot": "api/snapshot.json",
      "/api/rankings": "api/rankings.json",
    };
    window.fetch = function (input, init) {
      try {
        var raw =
          typeof input === "string"
            ? input
            : input && input.url
              ? input.url
              : String(input);
        var url = new URL(raw, window.location.href);
        if (url.origin === window.location.origin) {
          var pathname = url.pathname.replace(/\/+$/, "") || "/";
          var target = endpointFiles[pathname];
          if (target) {
            return realFetch(new URL(base + target, window.location.origin).href, init);
          }
        }
      } catch {
        /* fall through to the original fetch */
      }
      return realFetch(input, init);
    };
  }
})();
