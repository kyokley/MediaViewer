(function installMediaViewerUI(window, document) {
  "use strict";
  if (window.MediaViewerUI) return;

  var script = document.currentScript;
  var bootstrapUrl = script && script.dataset.bootstrapSrc;
  var instanceTypes = ["Dialog", "Drawer", "Menu", "Popover", "Tooltip", "Alert"];
  var ui = {
    ready: null,
    showDialog: function () {},
    configurePopovers: function () {},
    dispose: function () {},
  };
  window.MediaViewerUI = ui;

  if (!bootstrapUrl) {
    ui.ready = Promise.reject(new Error("Bootstrap bundle URL is missing"));
    return;
  }

  ui.ready = import(bootstrapUrl).then(function (bootstrap) {
    ui.showDialog = function (element) {
      if (!element) return;
      return bootstrap.Dialog.getOrCreateInstance(element).show();
    };
    ui.configurePopovers = function (root) {
      if (!root) return;
      root.querySelectorAll(".img-preview, .skip-btn").forEach(function (element) {
        var options = element.matches(".img-preview")
          ? { placement: "auto", html: true, delay: 200 }
          : undefined;
        bootstrap.Popover.getOrCreateInstance(element, options);
      });
    };
    ui.dispose = function (root) {
      if (!root) return;
      instanceTypes.forEach(function (type) {
        var Constructor = bootstrap[type];
        if (!Constructor) return;
        root.querySelectorAll("*").forEach(function (element) {
          var instance = Constructor.getInstance(element);
          if (instance) instance.dispose();
        });
      });
      instanceTypes.forEach(function (type) {
        var Constructor = bootstrap[type];
        var instance = Constructor && Constructor.getInstance(root);
        if (instance) instance.dispose();
      });
    };
  });
})(window, document);
