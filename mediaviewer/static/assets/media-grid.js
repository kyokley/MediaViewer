(function installMediaViewerGrid(window, document) {
  "use strict";
  if (window.MediaViewerGrid) return;

  var instances = new WeakMap();
  var active = new Set();
  var draw = 0;

  function library() {
    return window.gridjs && window.gridjs.Grid ? window.gridjs : null;
  }

  function dispose(root) {
    active.forEach(function (instance) {
      if (root && root !== instance.root && !root.contains(instance.root)) return;
      instance.active = false;
      instance.controller.abort();
      instance.observer.disconnect();
      if (instance.listenerParent)
        instance.listenerParent.removeEventListener("click", instance.clickHandler);
      if (window.MediaViewerUI && typeof window.MediaViewerUI.dispose === "function")
        window.MediaViewerUI.dispose(instance.root);
      instance.grid.destroy();
      instances.delete(instance.root);
      active.delete(instance);
    });
  }

  function setupRenderObserver(instance) {
    instance.observer = new MutationObserver(function (records) {
      if (!instance.active) return;
      if (window.MediaViewerUI && typeof window.MediaViewerUI.dispose === "function") records.forEach(function (record) {
        record.removedNodes.forEach(function (node) {
          if (node.nodeType === 1) window.MediaViewerUI.dispose(node);
        });
      });
      var rendered = instance.root.querySelector(".gridjs-container");
      if (!rendered) return;
      if (window.htmx) window.htmx.process(rendered);
      if (window.MediaViewerUI && typeof window.MediaViewerUI.configurePopovers === "function")
        window.MediaViewerUI.configurePopovers(rendered);
      rendered.querySelectorAll("tbody tr").forEach(function (row) {
        row.classList.add("base-row");
      });
    });
    instance.observer.observe(instance.root, { childList: true, subtree: true });
  }

  function own(instance, source) {
    instances.set(instance.root, instance);
    active.add(instance);
    setupRenderObserver(instance);
    source.remove();
    try {
      instance.root.replaceChildren();
      instance.grid.render(instance.root);
      return true;
    } catch (_) {
      instance.active = false;
      instance.observer.disconnect();
      if (instance.listenerParent)
        instance.listenerParent.removeEventListener("click", instance.clickHandler);
      active.delete(instance);
      instances.delete(instance.root);
      try { instance.grid.destroy(); } catch (_) {}
      instance.root.insertBefore(source, instance.root.firstChild);
      return false;
    }
  }

  function headers(source, sortable) {
    return Array.from(source.querySelectorAll("thead th")).map(function (th, index) {
      var column = { id: "media-column-" + index, name: library().html(th.innerHTML) };
      if (!sortable || th.classList.contains("nosort")) column.sort = false;
      else column.sort = { compare: compareCell };
      return column;
    });
  }

  function compareCell(a, b) {
    var left = a && typeof a === "object" ? a.sortKey : String(a == null ? "" : a);
    var right = b && typeof b === "object" ? b.sortKey : String(b == null ? "" : b);
    var leftDate = Date.parse(left);
    var rightDate = Date.parse(right);
    if (!Number.isNaN(leftDate) && !Number.isNaN(rightDate)) return Math.sign(leftDate - rightDate);
    var leftNumber = Number(left);
    var rightNumber = Number(right);
    if (left !== "" && right !== "" && Number.isFinite(leftNumber) && Number.isFinite(rightNumber))
      return Math.sign(leftNumber - rightNumber);
    return String(left).localeCompare(String(right), undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }

  function sourceRows(source, structured) {
    return Array.from(source.querySelectorAll("tbody tr")).map(function (row) {
      return Array.from(row.querySelectorAll("td")).map(function (cell) {
        var hiddenKey = cell.querySelector(".hidden_span");
        var value = {
          html: cell.innerHTML,
          sortKey: cell.getAttribute("data-sort") ||
            (hiddenKey && hiddenKey.textContent.trim()) || cell.textContent.trim(),
        };
        return structured ? value : library().html(value.html);
      });
    });
  }

  function stateKey(identity) {
    return "mediaviewer:grid:" + window.location.pathname + ":" + identity;
  }

  function loadState(identity) {
    try {
      var state = JSON.parse(window.localStorage.getItem(stateKey(identity)) || "null");
      return state && typeof state === "object" ? state : {};
    } catch (_) {
      return {};
    }
  }

  function saveState(instance) {
    try {
      window.localStorage.setItem(stateKey(instance.identity), JSON.stringify({
        search: instance.search || "",
        page: instance.page || 0,
      }));
    } catch (_) {}
  }

  function queryUrl(value, updates) {
    var url = new URL(value, window.location.href);
    Object.keys(updates).forEach(function (key) {
      url.searchParams.set(key, updates[key]);
    });
    return url.pathname + url.search;
  }

  function defaultOrder(url, order) {
    var result = new URL(url, window.location.href);
    (order || []).forEach(function (item, index) {
      result.searchParams.set("order[" + index + "][column]", item[0]);
      result.searchParams.set("order[" + index + "][dir]", item[1]);
    });
    return result.pathname + result.search;
  }

  function mount(root, options) {
    var Grid = library();
    var source = root && root.querySelector("table#myTable");
    if (!Grid || !source || instances.has(root)) return;
    var identity = options.server ? options.url : "static:" + (options.sort === false ? "requests" : "collection");
    var stored = loadState(identity);
    var controller = new AbortController();
    var instance = {
      root: root,
      identity: identity,
      controller: controller,
      active: true,
      page: Number.isInteger(stored.page) && stored.page >= 0 ? stored.page : 0,
      search: typeof stored.search === "string" ? stored.search : "",
      requestGeneration: 0,
      latestRequest: null,
      observer: null,
      grid: null,
      clickHandler: null,
      listenerParent: root.parentElement || null,
    };
    if (window.MediaViewerUI && typeof window.MediaViewerUI.dispose === "function")
      window.MediaViewerUI.dispose(source);
    var config;
    if (options.server) {
      var baseUrl = queryUrl(defaultOrder(options.url, options.order), {
        "search[value]": "",
        start: instance.page * 15,
        length: 15,
        draw: ++draw,
      });
      config = {
        columns: headers(source, true),
        server: {
          url: baseUrl,
          signal: controller.signal,
          data: function (request) {
            if (!instance.active) return Promise.resolve({ data: [], total: 0 });
            var generation = ++instance.requestGeneration;
            var requestUrl = new URL(request.url, window.location.href);
            var searchValue = requestUrl.searchParams.get("search[value]");
            var requestStart = Number(requestUrl.searchParams.get("start"));
            instance.search = searchValue === null ? "" : searchValue;
            instance.page = Number.isFinite(requestStart) && requestStart >= 0 ?
              Math.floor(requestStart / 15) : 0;
            saveState(instance);
            var transport = fetch(request.url, request).then(function (response) {
              if (!response.ok) throw new Error("Grid request failed");
              return response.json();
            }).then(function (json) {
              if (!instance.active) return { data: [], total: 0 };
              return {
                data: !json || !Array.isArray(json.data) ? [] :
                  json.data.map(function (row) {
                    return row.map(function (cell) {
                      return typeof cell === "string" ? Grid.html(cell) : cell;
                    });
                  }),
                total: Number(json && json.recordsFiltered) || 0,
              };
            }).catch(function (error) {
              if (!instance.active || error.name === "AbortError") return { data: [], total: 0 };
              throw new Error("Grid request failed");
            });
            var latestResult = transport.then(function (result) {
              if (!instance.active) return { data: [], total: 0 };
              return generation === instance.requestGeneration ? result : instance.latestRequest;
            }, function (error) {
              if (!instance.active) return { data: [], total: 0 };
              if (generation !== instance.requestGeneration) return instance.latestRequest;
              throw error;
            });
            instance.latestRequest = latestResult;
            return latestResult;
          },
        },
        search: {
          keyword: instance.search,
          server: {
            url: function (previous, keyword) {
              return queryUrl(previous, {
                "search[value]": keyword,
                start: 0,
                draw: ++draw,
              });
            },
          },
        },
        sort: {
          multiColumn: false,
          server: {
            url: function (previous, columns) {
              if (!columns.length) return previous;
              var col = columns[0];
              return queryUrl(previous, {
                "order[0][column]": col.index,
                "order[0][dir]": col.direction === 1 ? "asc" : "desc",
                draw: ++draw,
              });
            },
          },
        },
        pagination: {
          enabled: true,
          limit: 15,
          page: instance.page,
          server: {
            url: function (previous, page, limit) {
              return queryUrl(previous, { start: page * limit, length: limit, draw: ++draw });
            },
          },
        },
        fixedHeader: true,
        height: "450px",
      };
    } else {
      var localData = sourceRows(source, true);
      if (options.order && options.order.length) {
        localData.sort(function (left, right) {
          for (var i = 0; i < options.order.length; i += 1) {
            var item = options.order[i];
            var compared = compareCell(left[item[0]], right[item[0]]);
            if (compared) return compared * (item[1] === "desc" ? -1 : 1);
          }
          return 0;
        });
      }
      config = {
        columns: headers(source, options.sort !== false).map(function (column, index) {
          if (column.sort !== false) column.formatter = function (value) { return Grid.html(value.html); };
          if (column.sort !== false) column.sort.compare = compareCell;
          return column;
        }),
        data: localData.map(function (row) {
          return row.map(function (cell) {
            return options.sort === false ? library().html(cell.html) : cell;
          });
        }),
        sort: options.sort !== false,
        search: false,
        pagination: false,
      };
    }
    instance.grid = new Grid.Grid(config);
    instance.clickHandler = function (event) {
      var button = event.target.closest && event.target.closest("#media-grid-clear-viewed,#media-grid-mark-viewed");
      var toolbar = button && button.closest(".media-grid-toolbar");
      if (!button || !toolbar || !instance.listenerParent || toolbar.parentElement !== instance.listenerParent || !instance.listenerParent.contains(root)) return;
      var mark = button.id === "media-grid-mark-viewed";
      var payload = { media_files: {} };
      root.querySelectorAll(".viewed-checkbox").forEach(function (checkbox) {
        if (checkbox.checked === mark) return;
        checkbox.checked = mark;
        if (mark) checkbox.setAttribute("checked", "true");
        else checkbox.removeAttribute("checked");
        payload.media_files[checkbox.name] = mark;
      });
      if (Object.keys(payload.media_files).length) _ajaxCheckBox(payload, "media_file", false);
    };
    if (instance.listenerParent)
      instance.listenerParent.addEventListener("click", instance.clickHandler);
    own(instance, source);
  }

  function urlFor(page, filter) {
    return "/mediaviewer/ajax/" + encodeURIComponent(page) + "/" +
      (filter == null || filter === "" ? "" : encodeURIComponent(String(filter)) + "/");
  }

  window.MediaViewerGrid = {
    catalog: function (sortOrder, tableDataPage, filterId) {
      var root = document.getElementById("media-grid");
      mount(root, { server: true, order: sortOrder, url: urlFor(tableDataPage, filterId) });
    },
    collection: function (sortOrder) {
      mount(document.getElementById("media-grid"), { sort: true, order: sortOrder });
    },
    requests: function () {
      mount(document.getElementById("media-grid"), { sort: false });
    },
    dispose: dispose,
  };
})(window, document);
