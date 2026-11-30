(function installMediaViewerTheme(window, document) {
  "use strict";

  var root = document.documentElement;
  var media = window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  function apply(preference) {
    preference = preference || root.dataset.theme || "dark";
    var resolved =
      preference === "system"
        ? media && media.matches
          ? "dark"
          : "light"
        : preference;
    root.dataset.theme = preference;
    root.dataset.bsTheme = resolved;
    root.classList.toggle("light", resolved === "light");
    root.classList.toggle("dark", resolved === "dark");
  }

  if (media) {
    var listener = function () {
      if ((root.dataset.theme || "dark") === "system") apply("system");
    };
    if (media.addEventListener) media.addEventListener("change", listener);
    else if (media.addListener) media.addListener(listener);
  }
  window.MediaViewerTheme = { apply: apply };
  apply(root.dataset.theme || "dark");
})(window, document);
