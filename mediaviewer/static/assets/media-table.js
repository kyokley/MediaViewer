(function installMediaViewerTable(window, document) {
  "use strict";
  if (window.MediaViewerTable) return;

  var instances = new WeakMap();
  var active = new Set();
  var draw = 0;
  var STORAGE_VERSION = "mediaviewer:ag-grid:catalog-search:v1:";
  var ROW_HEIGHT = 52;
  var HEADER_HEIGHT = 44;
  var HOST_HEIGHT = "450px";

  function ag() {
    return window.agGrid && typeof window.agGrid.createGrid === "function" ? window.agGrid : null;
  }

  function queryUrl(value, updates) {
    var url = new URL(value, window.location.href);
    Object.keys(updates).forEach(function (key) { url.searchParams.set(key, updates[key]); });
    return url.pathname + url.search;
  }

  function loadSearch(identity) {
    try {
      var value = window.localStorage.getItem(STORAGE_VERSION + window.location.pathname + ":" + identity);
      return typeof value === "string" ? value : "";
    } catch (_) {
      return "";
    }
  }

  function saveSearch(instance) {
    try {
      window.localStorage.setItem(
        STORAGE_VERSION + window.location.pathname + ":" + instance.identity,
        instance.search,
      );
    } catch (_) {}
  }

  function compareCell(left, right) {
    var a = left && typeof left === "object" ? left.sortKey : String(left == null ? "" : left);
    var b = right && typeof right === "object" ? right.sortKey : String(right == null ? "" : right);
    var dateA = Date.parse(a);
    var dateB = Date.parse(b);
    if (!Number.isNaN(dateA) && !Number.isNaN(dateB)) return Math.sign(dateA - dateB);
    var numberA = Number(a);
    var numberB = Number(b);
    if (a !== "" && b !== "" && Number.isFinite(numberA) && Number.isFinite(numberB))
      return Math.sign(numberA - numberB);
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }

  function parseIdFromHtml(html, pattern) {
    var match = pattern.exec(html || "");
    return match ? match[1] : null;
  }

  function stableIdentity(sourceRow, cells, kind) {
    var rowId = sourceRow && sourceRow.getAttribute && sourceRow.getAttribute("data-row-id");
    if (rowId) {
      var separator = rowId.indexOf(":");
      return {
        entity: separator < 0 ? kind : rowId.slice(0, separator),
        id: separator < 0 ? rowId : rowId.slice(separator + 1),
      };
    }
    var joined = cells.map(function (cell) { return cell.html; }).join("\u0000");
    if (kind === "movie" || kind === "media_file") {
      var inputs = joined.match(/<input\b[^>]*>/gi) || [];
      var checkbox = null;
      inputs.some(function (input) {
        if (!/\bclass=["'][^"']*viewed-checkbox/i.test(input)) return false;
        checkbox = parseIdFromHtml(input, /\bname=["']([^"']+)["']/i);
        return Boolean(checkbox);
      });
      if (checkbox) return { entity: kind, id: checkbox };
    }
    if (kind === "tv") {
      var tvId = parseIdFromHtml(joined, /(?:tvshows|tvdetail)\/(\d+)\//i);
      if (tvId) return { entity: "tv", id: tvId };
    }
    if (kind === "request") {
      var requestId = parseIdFromHtml(joined, /(?:vote|done|giveup)-([\w-]+)/i);
      if (requestId) return { entity: "request", id: requestId };
    }
    var hash = 2166136261;
    for (var index = 0; index < joined.length; index += 1) {
      hash ^= joined.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return { entity: kind, id: "html-" + (hash >>> 0).toString(36) };
  }

  function sourceRows(source, kind) {
    return Array.from(source.querySelectorAll("tbody tr")).map(function (row) {
      var cells = Array.from(row.querySelectorAll("td")).map(function (cell) {
        var hidden = cell.querySelector(".hidden_span");
        return {
          html: cell.innerHTML,
          sortKey: cell.getAttribute("data-sort") || (hidden && hidden.textContent.trim()) || cell.textContent.trim(),
        };
      });
      var identity = stableIdentity(row, cells, kind);
      var data = { __entity: identity.entity, __id: identity.id, __cells: cells };
      cells.forEach(function (cell, index) { data["c" + index] = cell; });
      return data;
    });
  }

  function catalogRows(json, instance) {
    return (json.data || []).map(function (values) {
      var cells = values.map(function (html) {
        return { html: String(html == null ? "" : html), sortKey: String(html == null ? "" : html).replace(/<[^>]*>/g, " ").trim() };
      });
      var identity = stableIdentity(null, cells, instance.kind);
      var data = { __entity: identity.entity, __id: identity.id, __cells: cells };
      cells.forEach(function (cell, index) { data["c" + index] = cell; });
      return data;
    });
  }

  function resolveTheme(root) {
    var library = ag();
    var dark = document.documentElement.dataset.bsTheme === "dark" ||
      (root.closest && root.closest('[data-theme="dark"]'));
    var palette = {
      backgroundColor: "var(--bs-bg-body)",
      foregroundColor: "var(--bs-fg-body)",
      cellTextColor: "var(--bs-fg-body)",
      chromeBackgroundColor: "var(--bs-bg-1)",
      borderColor: "var(--bs-border-color)",
      accentColor: "var(--bs-primary-base)",
      fontFamily: "inherit",
    };
    return library.themeQuartz
      .withPart(dark ? library.colorSchemeDark : library.colorSchemeLight)
      .withParams(palette);
  }

  function columnWidths(kind, headers) {
    if (kind === "movie" || kind === "media_file") return [96, 200, 110, 150, 165];
    if (kind === "tv") return [220, 190];
    if (kind === "request") return headers.length > 3 ? [220, 110, 105, 140, 100, 110] : [220, 110, 105];
    return [240, 180];
  }

  function sourceHeader(source) {
    return Array.from(source.querySelectorAll("thead th"));
  }

  function disposePopovers(node) {
    if (window.MediaViewerUI && typeof window.MediaViewerUI.dispose === "function")
      window.MediaViewerUI.dispose(node);
  }

  function actionKey(entity, id) {
    return entity + ":" + id;
  }

  function recordForLoadedNode(instance, entity, id) {
    var found = null;
    if (!instance.api) return found;
    instance.api.forEachNode(function (node) {
      if (node.data && node.data.__entity === entity && String(node.data.__id) === String(id)) found = node.data;
    });
    return found;
  }

  function rawChecked(row) {
    if (!row || !row.__cells) return false;
    var html = row.__cells.map(function (cell) { return cell.html; }).join(" ");
    return (html.match(/<input\b[^>]*>/gi) || []).some(function (input) {
      return /\bclass=["'][^"']*viewed-checkbox/i.test(input) && /\bchecked(?:\s|=|>)/i.test(input);
    });
  }

  function refreshOverlay(instance, entity, id) {
    if (!instance.active || !instance.api) return;
    var nodes = [];
    instance.api.forEachNode(function (node) {
      if (node.data && node.data.__entity === entity && String(node.data.__id) === String(id)) nodes.push(node);
    });
    if (nodes.length) instance.api.refreshCells({ rowNodes: nodes, force: true });
  }

  function applyActions(container, overlay, entity, id) {
    if (!overlay || !overlay.actions) return;
    Object.keys(overlay.actions).forEach(function (action) {
      var result = overlay.actions[action];
      if (!result) return;
      if (result.votes != null) {
        var count = container.querySelector("#numberOfVotes-" + id);
        if (count) count.textContent = String(result.votes);
      }
      if (result.messageHtml != null) {
        var targetId = action === "vote" ? "vote-" : action === "done" ? "done-" : action === "giveup" ? "giveup-" : "report-";
        var target = container.querySelector("#" + targetId + id) || container.querySelector('[name="' + targetId + id + '"]');
        if (target) {
          disposePopovers(target);
          target.outerHTML = result.messageHtml;
        }
      }
    });
  }

  function createRenderer(instance, columnIndex) {
    function MediaCellRenderer() {}
    MediaCellRenderer.prototype.init = function (params) {
      this.params = params;
      this.destroyed = false;
      this.renderGeneration = 0;
      this.gui = document.createElement("div");
      this.gui.className = "media-table-cell-content";
      this.render(params);
    };
    MediaCellRenderer.prototype.render = function (params) {
      if (!this.gui) return;
      this.renderGeneration += 1;
      var renderGeneration = this.renderGeneration;
      disposePopovers(this.gui);
      var cell = params.data && params.data.__cells && params.data.__cells[columnIndex];
      this.gui.innerHTML = cell ? cell.html : "";
      this.data = params.data;
      this.applyOverlays(params.data);
      var gui = this.gui;
      var renderer = this;
      Promise.resolve().then(function () {
        if (renderer.destroyed || renderer.renderGeneration !== renderGeneration || !gui.isConnected) return;
        if (window.htmx && typeof window.htmx.process === "function") window.htmx.process(gui);
        if (window.MediaViewerUI && typeof window.MediaViewerUI.configurePopovers === "function")
          window.MediaViewerUI.configurePopovers(gui);
      });
    };
    MediaCellRenderer.prototype.applyOverlays = function (data) {
      if (!this.gui || !data) return;
      var overlay = instance.overlays.get(actionKey(data.__entity, data.__id));
      if (overlay && overlay.viewed != null) {
        var checkbox = this.gui.querySelector(".viewed-checkbox");
        if (checkbox) {
          checkbox.checked = overlay.viewed;
          if (overlay.pending) checkbox.setAttribute("disabled", "disabled");
          else checkbox.removeAttribute("disabled");
          if (overlay.viewed) checkbox.setAttribute("checked", "checked");
          else checkbox.removeAttribute("checked");
        }
      }
      applyActions(this.gui, overlay, data.__entity, data.__id);
    };
    MediaCellRenderer.prototype.getGui = function () { return this.gui; };
    MediaCellRenderer.prototype.refresh = function (params) {
      this.params = params;
      if (this.data !== params.data) this.render(params);
      else this.applyOverlays(params.data);
      return true;
    };
    MediaCellRenderer.prototype.destroy = function () {
      this.destroyed = true;
      this.renderGeneration += 1;
      if (this.gui) disposePopovers(this.gui);
      this.gui = null;
      this.params = null;
    };
    return MediaCellRenderer;
  }

  function interactiveKeyboard(params) {
    var target = params.event.target;
    var event = params.event;
    if (!target || !target.matches) return false;
    var cell = target.closest ? target.closest(".ag-cell") : null;
    if (!cell && target.matches(".ag-cell")) cell = target;
    if (event.key === "Enter" || event.key === " ")
      return target.matches("a,button,input,select,textarea,[tabindex]:not([tabindex='-1'])");
    if (event.key !== "Tab" || !cell) return false;
    var focusable = cell.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])");
    if (!focusable.length) return false;
    var index = Array.prototype.indexOf.call(focusable, target);
    if (index < 0) {
      var next = event.shiftKey ? focusable[focusable.length - 1] : focusable[0];
      next.focus();
      event.preventDefault();
      return true;
    }
    return event.shiftKey ? index > 0 : index < focusable.length - 1;
  }

  function gridColumns(instance, headers, widths) {
    var count = headers.length;
    var flexIndex = instance.kind === "movie" || instance.kind === "media_file" ? 1 : 0;
    return headers.map(function (header, index) {
      var noSort = header.classList.contains("nosort") || instance.kind === "request";
      var width = widths[index] || 110;
      return {
        colId: "media-col-" + index,
        field: "c" + index,
        headerName: header.textContent.trim(),
        minWidth: width,
        width: index === flexIndex ? undefined : width,
        flex: index === flexIndex ? 2 : 0,
        sortable: !noSort,
        sortingOrder: ["asc", "desc"],
        filter: false,
        cellDataType: false,
        cellRenderer: createRenderer(instance, index),
        cellRendererParams: { suppressMouseEventHandling: function () { return true; } },
        suppressKeyboardEvent: interactiveKeyboard,
      };
    });
  }

  function sortSignature(sortModel) {
    return JSON.stringify((sortModel || []).map(function (item) { return [item.colId, item.sort]; }));
  }

  function sortIndex(instance, sortModel) {
    if (!sortModel || !sortModel.length) return null;
    var match = /^media-col-(\d+)$/.exec(sortModel[0].colId);
    return match ? { index: Number(match[1]), dir: sortModel[0].sort } : null;
  }

  function abortQuery(instance) {
    instance.queryGeneration += 1;
    instance.controllers.forEach(function (controller) { controller.abort(); });
    instance.controllers.clear();
    instance.querySignature = null;
  }

  function makeDatasource(instance) {
    var datasource = {
      getRows: function (params) {
        if (!instance.active) return;
        var sig = instance.search + "\u0000" + sortSignature(params.sortModel);
        if (sig !== instance.querySignature) {
          abortQuery(instance);
          instance.querySignature = sig;
        }
        var generation = instance.queryGeneration;
        var request = { settled: false, controller: new AbortController() };
        instance.controllers.add(request.controller);
        function settle(method, rows, total) {
          if (request.settled) return;
          request.settled = true;
          instance.controllers.delete(request.controller);
          if (!instance.active || generation !== instance.queryGeneration) return;
          if (method === "success") params.successCallback(rows, total);
          else params.failCallback();
        }
        if (instance.localRows) {
          var rows = instance.localRows.slice();
          (instance.kind === "request" ? [] : (params.sortModel || []).slice(0, 1)).forEach(function (sort) {
            var col = sortIndex(instance, [sort]);
            if (!col) return;
            rows.sort(function (a, b) {
              var comparison = compareCell(a.__cells[col.index], b.__cells[col.index]);
              return sort.sort === "desc" ? comparison * -1 : comparison;
            });
          });
          settle("success", rows.slice(params.startRow, params.endRow), rows.length);
          return;
        }
        var query = {
          start: params.startRow,
          length: params.endRow - params.startRow,
          "search[value]": instance.search,
          draw: ++draw,
        };
        var order = sortIndex(instance, params.sortModel);
        if (order) {
          query["order[0][column]"] = order.index;
          query["order[0][dir]"] = order.dir;
        }
        fetch(queryUrl(instance.url, query), {
          method: "GET",
          signal: request.controller.signal,
          headers: { Accept: "application/json" },
        }).then(function (response) {
          if (!response.ok) throw new Error("Table request failed");
          return response.json();
        }).then(function (json) {
          if (!json || !Array.isArray(json.data)) throw new Error("Invalid table response");
          settle("success", catalogRows(json, instance), Number(json.recordsFiltered) || 0);
        }).catch(function () {
          settle("fail");
        });
      },
      destroy: function () { abortQuery(instance); },
    };
    return datasource;
  }

  function apiOptions(instance, headers, widths) {
    var defaultSort = instance.order || [];
    var colDefs = gridColumns(instance, headers, widths);
    defaultSort.forEach(function (order, index) {
      var col = colDefs[order[0]];
      if (col && col.sortable) {
        col.sort = order[1] === "desc" ? "desc" : "asc";
        col.sortIndex = index;
      }
    });
    return {
      theme: resolveTheme(instance.root),
      rowModelType: "infinite",
      datasource: instance.datasource,
      cacheBlockSize: 50,
      maxBlocksInCache: 5,
      maxConcurrentDatasourceRequests: 2,
      rowHeight: ROW_HEIGHT,
      headerHeight: HEADER_HEIGHT,
      suppressMultiSort: true,
      defaultColDef: { minWidth: 110, flex: 1, resizable: true, filter: false },
      columnDefs: colDefs,
      getRowId: function (params) { return actionKey(params.data.__entity, params.data.__id); },
      onGridReady: function (event) { instance.api = event.api; },
    };
  }

  function invalidateAndPurge(instance) {
    abortQuery(instance);
    if (instance.api) {
      instance.api.ensureIndexVisible(0, "top");
      instance.api.purgeInfiniteCache();
    }
  }

  function setupSearch(instance) {
    if (!instance.url) return;
    var input = document.getElementById("media-table-search");
    if (!input) return;
    input.value = instance.search;
    instance.searchInput = input;
    instance.searchHandler = function () {
      if (instance.searchTimer) clearTimeout(instance.searchTimer);
      instance.searchTimer = setTimeout(function () {
        instance.searchTimer = null;
        var value = input.value;
        if (value === instance.search) return;
        instance.search = value;
        saveSearch(instance);
        invalidateAndPurge(instance);
      }, 250);
    };
    input.addEventListener("input", instance.searchHandler);
  }

  function bindToolbar(instance) {
    var parent = instance.root.parentElement;
    var toolbar = parent && parent.querySelector(".media-grid-toolbar");
    if (!toolbar) return;
    instance.toolbar = toolbar;
    instance.toolbarHandler = function (event) {
      var button = event.target.closest && event.target.closest("#media-grid-clear-viewed,#media-grid-mark-viewed");
      if (!button || !toolbar.contains(button)) return;
      var mark = button.id === "media-grid-mark-viewed";
      var states = {};
      instance.root.querySelectorAll(".viewed-checkbox:not(:disabled)").forEach(function (checkbox) {
        if (Boolean(checkbox.checked) !== mark) states[checkbox.name] = mark;
      });
      if (!Object.keys(states).length || typeof window._ajaxCheckBox !== "function") return;
      window._ajaxCheckBox({ media_files: states }, "media_file", false);
    };
    parent = instance.root.parentElement;
    if (parent) {
      instance.toolbarParent = parent;
      parent.addEventListener("click", instance.toolbarHandler);
    }
  }

  function mount(kind, sortOrder, page, filter) {
    var library = ag();
    var root = document.getElementById("media-grid");
    var source = root && root.querySelector("#myTable");
    if (!library || !source || instances.has(root)) return;
    var isCatalog = kind === "movie" || kind === "media_file" || kind === "tv";
    var url = isCatalog ? "/mediaviewer/ajax/" + encodeURIComponent(page) + "/" +
      (filter == null || filter === "" ? "" : encodeURIComponent(String(filter)) + "/") : null;
    var identity = url || kind;
    var instance = {
      root: root,
      kind: kind,
      identity: identity,
      url: url,
      order: sortOrder || [],
      search: url ? loadSearch(identity) : "",
      active: true,
      api: null,
      datasource: null,
      controllers: new Set(),
      queryGeneration: 0,
      querySignature: null,
      overlays: new Map(),
      searchInput: null,
      searchHandler: null,
      searchTimer: null,
      toolbarParent: null,
      toolbarHandler: null,
      localRows: url ? null : sourceRows(source, kind),
    };
    var headers = sourceHeader(source);
    var widths = columnWidths(kind, headers);
    disposePopovers(source);
    instance.datasource = makeDatasource(instance);
    var options = apiOptions(instance, headers, widths);
    try {
      root.replaceChildren();
      instance.api = library.createGrid(root, options);
      instances.set(root, instance);
      active.add(instance);
      setupSearch(instance);
      bindToolbar(instance);
      return instance;
    } catch (_) {
      if (instance.api && instance.api.destroy) instance.api.destroy();
      instance.datasource.destroy();
      root.replaceChildren(source);
      return null;
    }
  }

  function dispose(root) {
    Array.from(active).forEach(function (instance) {
      if (root && root !== instance.root && !root.contains(instance.root)) return;
      instance.active = false;
      abortQuery(instance);
      if (instance.searchTimer) clearTimeout(instance.searchTimer);
      if (instance.searchInput && instance.searchHandler)
        instance.searchInput.removeEventListener("input", instance.searchHandler);
      if (instance.toolbarParent && instance.toolbarHandler)
        instance.toolbarParent.removeEventListener("click", instance.toolbarHandler);
      if (instance.api && typeof instance.api.destroy === "function") instance.api.destroy();
      if (instance.datasource) instance.datasource.destroy();
      instance.overlays.clear();
      disposePopovers(instance.root);
      instances.delete(instance.root);
      active.delete(instance);
    });
  }

  function supported(instance, entity) {
    if (instance.kind === "movie") return entity === "movie";
    if (instance.kind === "media_file") return entity === "media_file";
    if (instance.kind === "tv") return entity === "tv";
    if (instance.kind === "collection") return entity === "movie" || entity === "tv";
    if (instance.kind === "request") return entity === "request";
    return false;
  }

  function updateViewed(group, states, phase) {
    var entity = group === "movies" ? "movie" : group === "media_files" ? "media_file" : null;
    if (!entity) return false;
    var handled = false;
    active.forEach(function (instance) {
      if (!instance.active || !supported(instance, entity)) return;
      handled = true;
      Object.keys(states || {}).forEach(function (id) {
        var key = actionKey(entity, id);
        var current = instance.overlays.get(key) || { actions: {} };
        var desired = Boolean(states[id]);
        var row = recordForLoadedNode(instance, entity, id);
        if (phase === "pending") {
          var previous = current.viewed == null ? (row ? rawChecked(row) : !desired) : current.viewed;
          instance.overlays.set(key, { viewed: desired, previous: previous, pending: true, actions: current.actions || {} });
        } else if (phase === "saved") {
          instance.overlays.set(key, { viewed: desired, pending: false, actions: current.actions || {} });
        } else if (phase === "failed") {
          var previous = current.previous == null ? !desired : current.previous;
          instance.overlays.set(key, { viewed: previous, pending: false, actions: current.actions || {} });
        }
        refreshOverlay(instance, entity, id);
      });
    });
    return handled;
  }

  function updateAction(entity, id, action, result) {
    var valid = (entity === "movie" || entity === "media_file") && action === "report" ||
      entity === "request" && ["vote", "done", "giveup"].indexOf(action) >= 0;
    if (!valid) return false;
    var handled = false;
    active.forEach(function (instance) {
      if (!instance.active || !supported(instance, entity)) return;
      handled = true;
      var key = actionKey(entity, id);
      var current = instance.overlays.get(key) || { actions: {} };
      var actions = Object.assign({}, current.actions || {});
      actions[action] = result || {};
      instance.overlays.set(key, Object.assign({}, current, { actions: actions }));
      refreshOverlay(instance, entity, id);
    });
    return handled;
  }

  window.MediaViewerTable = {
    catalog: function (order, tableDataPage, filterId) {
      var kind = tableDataPage === "ajaxmovierows" ? "movie" :
        tableDataPage === "ajaxtvshowssummary" ? "tv" : "media_file";
      return mount(kind, order, tableDataPage, filterId);
    },
    collection: function (order) { return mount("collection", order); },
    requests: function () { return mount("request", []); },
    dispose: dispose,
    updateViewed: updateViewed,
    updateAction: updateAction,
  };
})(window, document);
