const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtimePath = path.resolve(__dirname, "../../static/assets/media-table.js");
const vendorPath = path.resolve(__dirname, "../../../node_modules/ag-grid-community/dist/ag-grid-community.min.js");

function element({ id = "", tagName = "DIV", textContent = "", innerHTML = "", dataRowId = null } = {}) {
    const listeners = new Map();
    const attrs = new Map();
    if (dataRowId) attrs.set("data-row-id", dataRowId);
    return {
        id, tagName, nodeType: tagName === "#text" ? 3 : 1,
        textContent, innerHTML, children: [], childNodes: [], parentElement: null,
        dataset: {}, className: "", isConnected: true,
        classList: { contains: () => false },
        addEventListener(type, callback) { listeners.set(type, callback); },
        removeEventListener(type, callback) { if (listeners.get(type) === callback) listeners.delete(type); },
        dispatch(type, event = {}) { listeners.get(type)?.({ target: this, ...event }); },
        querySelector(selector) { return this.children.find((item) => item.selector === selector) || null; },
        querySelectorAll(selector) { return this.children.filter((item) => item.selector === selector); },
        appendChild(node) {
            if (node.nodeType === 1) this.children.push(node);
            this.childNodes.push(node);
            node.parentElement = this;
            return node;
        },
        replaceChildren(...nodes) {
            this.children.forEach((node) => { node.parentElement = null; });
            this.children = [];
            this.childNodes = [];
            nodes.forEach((node) => this.appendChild(node));
        },
        contains(node) { return node === this || this.children.includes(node); },
        closest() { return null; },
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((node) => node !== this);
            this.parentElement.childNodes = this.parentElement.childNodes.filter((node) => node !== this);
            this.parentElement = null;
        },
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) {
            attrs.set(name, value);
            if (name === "disabled") this.disabled = true;
            if (name === "checked") this.checked = true;
        },
        removeAttribute(name) {
            attrs.delete(name);
            if (name === "disabled") this.disabled = false;
            if (name === "checked") this.checked = false;
        },
    };
}

function makeHost({ headers = ["Viewed", "Name", "Link", "Timestamp", "Report"], rows = [] } = {}) {
    const host = element({ id: "media-grid" });
    const source = element({ id: "myTable", tagName: "TABLE" });
    const headerNodes = headers.map((entry) => {
        const name = typeof entry === "string" ? entry : entry.text;
        const th = element({ tagName: "TH", textContent: name });
        th.classList.contains = (className) => className === "nosort" && Boolean(entry.nosort);
        return th;
    });
    const rowNodes = rows.map(({ id, cells }) => {
        const row = element({ tagName: "TR", dataRowId: id });
        const tds = cells.map((cell) => {
            const td = element({ tagName: "TD", textContent: cell.text || cell.html, innerHTML: cell.html });
            td.querySelector = (selector) => selector === ".hidden_span" && cell.hiddenSort
                ? { textContent: cell.hiddenSort } : null;
            td.getAttribute = (name) => name === "data-sort" ? cell.sortKey || null : null;
            return td;
        });
        row.querySelectorAll = (selector) => selector === "td" ? tds : [];
        return row;
    });
    source.querySelectorAll = (selector) => {
        if (selector === "thead th") return headerNodes;
        if (selector === "tbody tr") return rowNodes;
        return [];
    };
    host.appendChild(source);
    host.querySelector = (selector) => selector === "#myTable" && host.children.includes(source) ? source : null;
    return { host, source, headerNodes, rowNodes };
}

function makeStorage(initial = {}) {
    const state = new Map(Object.entries(initial));
    return {
        getItem(key) { return state.has(key) ? state.get(key) : null; },
        setItem(key, value) { state.set(key, String(value)); },
    };
}

function loadAdapter({ host = makeHost().host, headers = null, rows = null, searchInput: suppliedSearchInput = null, overrides = {} } = {}) {
    const grids = [];
    const requests = [];
    const themes = [];
    const themeRoot = {
        withParams(params) { themes.push(params); return { params }; },
    };
    const api = {
        nodes: [], refreshes: [], purgeCount: 0, destroyed: 0, calls: [],
        forEachNode(callback) { this.nodes.forEach(callback); },
        refreshCells(params) { this.refreshes.push(params); },
        purgeInfiniteCache() { this.purgeCount += 1; this.calls.push("purge"); },
        ensureIndexVisible(index, position) { this.calls.push(`visible:${index}:${position}`); },
        destroy() { this.destroyed += 1; },
    };
    const grid = {
        themeQuartz: { withPart(part) { return { withParams(params) { themes.push({ part, params }); return { part, params }; } }; } },
        colorSchemeDark: "dark",
        colorSchemeLight: "light",
        createGrid(root, options) {
            grids.push({ root, options, emptyAtCreate: root.childNodes.length === 0 });
            if (overrides.createGridError) throw overrides.createGridError;
            options.onGridReady({ api });
            return api;
        },
    };
    const { source } = makeHost({ headers: headers || undefined, rows: rows || undefined });
    if (host.querySelector("#myTable")) {
        const current = host.querySelector("#myTable");
        host.replaceChildren(current);
    } else host.appendChild(source);
    const searchInput = suppliedSearchInput || overrides.searchInput || element({ id: "media-table-search" });
    const document = overrides.document || {
        documentElement: { dataset: { bsTheme: overrides.dark ? "dark" : "light" } },
        getElementById(id) { return id === "media-grid" ? host : id === "media-table-search" ? searchInput : null; },
        querySelector() { return null; },
        createElement(tagName) {
            const node = element({ tagName });
            let html = "";
            node.querySelector = (selector) => selector === ".viewed-checkbox" ? node.checkbox || null : null;
            Object.defineProperty(node, "innerHTML", {
                get() { return html; },
                set(value) {
                    html = value;
                    const checkboxHtml = /<input\b[^>]*class=["'][^"']*viewed-checkbox[^"']*["'][^>]*>/i.exec(value || "");
                    node.checkbox = checkboxHtml ? element({ tagName: "INPUT" }) : null;
                    if (node.checkbox) {
                        node.checkbox.checked = /\bchecked(?:\s|=|>)/i.test(checkboxHtml[0]);
                        node.checkbox.disabled = /\bdisabled(?:\s|=|>)/i.test(checkboxHtml[0]);
                        node.checkbox.focusCalls = 0;
                        node.checkbox.focus = () => { node.checkbox.focusCalls += 1; };
                    }
                },
            });
            return node;
        },
    };
    const fetch = overrides.fetch || ((url, options) => {
        requests.push({ url, options });
        return Promise.resolve({ ok: true, json: async () => ({ data: [], recordsFiltered: 0 }) });
    });
    const window = {
        agGrid: grid,
        location: { href: "http://localhost/mediaviewer/movies/", pathname: "/mediaviewer/movies/" },
        localStorage: overrides.localStorage || makeStorage(),
        MediaViewerUI: overrides.MediaViewerUI || { dispose() {}, configurePopovers() {} },
        htmx: { process() {} },
        ...overrides.window,
    };
    const context = vm.createContext({
        window, document, fetch, URL, AbortController, Promise,
        setTimeout: overrides.setTimeout || setTimeout,
        clearTimeout: overrides.clearTimeout || clearTimeout,
    });
    vm.runInContext(fs.readFileSync(runtimePath, "utf8"), context, { filename: runtimePath });
    return { api, context, document, grids, host, requests, searchInput, source, themes, window };
}

function getRows(datasource, options) {
    return new Promise((resolve, reject) => datasource.getRows({
        startRow: options.startRow || 0,
        endRow: options.endRow || 50,
        sortModel: options.sortModel || [],
        filterModel: {},
        successCallback: (rows, total) => resolve({ rows, total }),
        failCallback: () => reject(new Error("datasource failed")),
    }));
}

test("installed official AG Grid Community UMD is exact and exposes the expected bundle", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../node_modules/ag-grid-community/package.json"), "utf8"));
    assert.equal(pkg.version, "36.3.0");
    assert.ok(fs.existsSync(vendorPath));
    const source = fs.readFileSync(vendorPath, "utf8");
    assert.match(source, /InfiniteRowModelModule|infiniteRowModel/);
    assert.match(source, /themeQuartz/);
});

test("adapter exposes only MediaViewerTable API and initializes an infinite Quartz grid", () => {
    const { host } = makeHost();
    const { api, grids, window } = loadAdapter({ host });
    assert.deepEqual(Object.keys(window.MediaViewerTable).sort(), [
        "catalog", "collection", "dispose", "requests", "updateAction", "updateViewed",
    ]);
    assert.equal(window.MediaViewerGrid, undefined);
    window.MediaViewerTable.catalog([[3, "desc"]], "ajaxmovierows");
    const { options } = grids[0];
    assert.equal(options.rowModelType, "infinite");
    assert.equal(options.cacheBlockSize, 50);
    assert.equal(options.maxBlocksInCache, 5);
    assert.equal(options.maxConcurrentDatasourceRequests, 2);
    assert.equal(options.rowHeight, 52);
    assert.equal(options.headerHeight, 44);
    assert.equal(options.suppressMultiSort, true);
    assert.equal(options.columnDefs[3].sort, "desc");
    assert.equal(options.columnDefs[3].colId, "media-col-3");
    assert.equal(options.getRowId({ data: { __entity: "movie", __id: "8" } }), "movie:8");
    assert.equal(api.destroyed, 0);
});

test("host whitespace is removed before AG Grid creation and nosort headers stay unsortable", () => {
    const { host } = makeHost({ headers: ["Viewed", { text: "Title", nosort: true }, "Action"] });
    host.childNodes.push({ nodeType: 3, textContent: "\n  " });
    const { grids, window } = loadAdapter({ host });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    assert.equal(grids[0].emptyAtCreate, true);
    assert.equal(host.childNodes.length, 0);
    assert.equal(grids[0].options.columnDefs[1].sortable, false);
});

test("Quartz uses AG Grid supported Bootstrap palette parameter names", () => {
    const { host } = makeHost();
    const context = loadAdapter({ host, overrides: { dark: true } });
    context.window.MediaViewerTable.catalog([], "ajaxmovierows");
    const theme = context.grids[0].options.theme;
    assert.equal(theme.part, "dark");
    assert.equal(theme.params.backgroundColor, "var(--bs-bg-body)");
    assert.equal(theme.params.foregroundColor, "var(--bs-fg-body)");
    assert.equal(theme.params.chromeBackgroundColor, "var(--bs-bg-1)");
    assert.equal(theme.params.borderColor, "var(--bs-border-color)");
    assert.equal(theme.params.accentColor, "var(--bs-primary-base)");
    assert.equal(theme.params.cellTextColor, "var(--bs-fg-body)");
    assert.equal("textColor" in theme.params, false);
    assert.equal("headerTextColor" in theme.params, false);
});

test("catalog datasource maps exact backend total and server sort/range query", async () => {
    const { host } = makeHost();
    const { grids, requests, window } = loadAdapter({ host, overrides: {
        fetch: async (url, options) => {
            requests.push({ url, options });
            return { ok: true, json: async () => ({
                data: [["<input class='viewed-checkbox' name='42'>", "A Movie", "", "Date", "<button>Report</button>"]],
                recordsFiltered: 91,
            }) };
        },
    } });
    window.MediaViewerTable.catalog([[3, "desc"]], "ajaxmovierows", "7");
    const result = await getRows(grids[0].options.datasource, {
        startRow: 50, endRow: 100, sortModel: [{ colId: "media-col-3", sort: "desc" }],
    });
    const url = new URL(requests[0].url, "http://localhost");
    assert.equal(url.pathname, "/mediaviewer/ajax/ajaxmovierows/7/");
    assert.equal(url.searchParams.get("start"), "50");
    assert.equal(url.searchParams.get("length"), "50");
    assert.equal(url.searchParams.get("search[value]"), "");
    assert.equal(url.searchParams.get("order[0][column]"), "3");
    assert.equal(url.searchParams.get("order[0][dir]"), "desc");
    assert.equal(result.total, 91);
    assert.equal(result.rows[0].__entity, "movie");
    assert.equal(result.rows[0].__id, "42");
});

test("same-query infinite blocks complete independently in either order", async () => {
    const pending = [];
    const { grids, window } = loadAdapter({ overrides: {
        fetch: (url, options) => new Promise((resolve, reject) => pending.push({ resolve, reject, url, options })),
    } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const datasource = grids[0].options.datasource;
    const first = getRows(datasource, { startRow: 0, endRow: 50 });
    const second = getRows(datasource, { startRow: 50, endRow: 100 });
    assert.equal(pending.length, 2);
    pending[1].resolve({ ok: true, json: async () => ({ data: [["B"]], recordsFiltered: 75 }) });
    pending[0].resolve({ ok: true, json: async () => ({ data: [["A"]], recordsFiltered: 75 }) });
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.rows[0].__cells[0].html, "A");
    assert.equal(b.rows[0].__cells[0].html, "B");
    assert.equal(a.total, 75);
    assert.equal(b.total, 75);
});

test("changed sort invalidates old query while current failures settle once", async () => {
    const pending = [];
    const successes = [];
    let failures = 0;
    const { grids, window } = loadAdapter({ overrides: {
        fetch: (url, options) => new Promise((resolve, reject) => pending.push({ resolve, reject, url, options })),
    } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const datasource = grids[0].options.datasource;
    const capture = (sortModel, callback) => datasource.getRows({
        startRow: 0, endRow: 50, sortModel, filterModel: {},
        successCallback: (rows, total) => { successes.push({ rows, total }); callback?.(); },
        failCallback: () => { failures += 1; callback?.(); },
    });
    let oldCallback = false;
    capture([{ colId: "media-col-1", sort: "asc" }], () => { oldCallback = true; });
    const current = new Promise((resolve) => capture([{ colId: "media-col-1", sort: "desc" }], resolve));
    assert.equal(pending[0].options.signal.aborted, true);
    pending[1].resolve({ ok: true, json: async () => ({ data: [["current"]], recordsFiltered: 1 }) });
    await current;
    pending[0].reject(new Error("obsolete request"));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(successes.length, 1);
    assert.equal(successes[0].rows[0].__cells[0].html, "current");
    assert.equal(failures, 0);
    assert.equal(oldCallback, false);
    let failureCount = 0;
    const failedRequest = new Promise((resolve) => datasource.getRows({
        startRow: 0, endRow: 50, sortModel: [{ colId: "media-col-1", sort: "desc" }], filterModel: {},
        successCallback() { resolve(); }, failCallback() { failureCount += 1; resolve(); },
    }));
    pending[2].reject(new Error("current request failed"));
    await failedRequest;
    assert.equal(failureCount, 1);
});

test("interactive cell keyboard callback uses documented event params and scoped Tab behavior", () => {
    const { grids, window } = loadAdapter();
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const suppressKeyboardEvent = grids[0].options.columnDefs[1].suppressKeyboardEvent;
    let cell;
    const first = { matches: (selector) => selector.includes("input"), closest: () => cell, focusCalls: 0, focus() { this.focusCalls += 1; } };
    const second = { matches: (selector) => selector.includes("button"), closest: () => cell };
    const focusable = [first, second];
    cell = {
        matches: (selector) => selector === ".ag-cell",
        closest: () => cell,
        querySelectorAll: () => focusable,
        focusCalls: 0,
        focus() { this.focusCalls += 1; },
    };
    const keyEvent = (target, key, shiftKey = false) => {
        let prevented = 0;
        return {
            event: { target, key, shiftKey, preventDefault() { prevented += 1; } },
            prevented: () => prevented,
        };
    };
    const intoCell = keyEvent(cell, "Tab");
    assert.equal(suppressKeyboardEvent({ event: intoCell.event }), true);
    assert.equal(first.focusCalls, 1);
    assert.equal(intoCell.prevented(), 1);
    assert.equal(suppressKeyboardEvent({ event: keyEvent(first, "Tab").event }), true);
    assert.equal(suppressKeyboardEvent({ event: keyEvent(second, "Tab").event }), false);
    assert.equal(suppressKeyboardEvent({ event: keyEvent(first, "Tab", true).event }), false);
    assert.equal(suppressKeyboardEvent({ event: keyEvent(second, "Tab", true).event }), true);
    const space = keyEvent(first, " ");
    assert.equal(suppressKeyboardEvent({ event: space.event }), true);
    assert.equal(space.prevented(), 0);
});

test("search is debounced, persisted separately, and aborts previous query", async () => {
    let timerCallback;
    let timerId = 0;
    const timers = new Map();
    const searchInput = element({ id: "media-table-search" });
    searchInput.value = "";
    let resolveFetch;
    const { api, grids, requests, window } = loadAdapter({ searchInput, overrides: {
        setTimeout: (callback, delay) => { timerCallback = callback; timers.set(++timerId, delay); return timerId; },
        clearTimeout: (id) => timers.delete(id),
        fetch: (url, options) => {
            requests.push({ url, options });
            return new Promise((resolve) => { resolveFetch = resolve; });
        },
    } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const datasource = grids[0].options.datasource;
    let oldCallback = false;
    datasource.getRows({
        startRow: 0, endRow: 50, sortModel: [], filterModel: {},
        successCallback() { oldCallback = true; }, failCallback() { oldCallback = true; },
    });
    searchInput.value = "word";
    searchInput.dispatch("input");
    assert.equal(timers.get(timerId), 250);
    timerCallback();
    assert.equal(api.purgeCount, 1);
    assert.deepEqual(api.calls, ["visible:0:top", "purge"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.signal.aborted, true);
    assert.equal(window.localStorage.getItem("mediaviewer:ag-grid:catalog-search:v1:/mediaviewer/movies/:/mediaviewer/ajax/ajaxmovierows/"), "word");
    resolveFetch?.({ ok: true, json: async () => ({ data: [], recordsFiltered: 0 }) });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(oldCallback, false);
});

test("viewed overlays rollback and commit without replacing checkbox renderer DOM", async () => {
    const { grids, window } = loadAdapter({ overrides: {
        fetch: async () => ({ ok: true, json: async () => ({
            data: [["<input class='viewed-checkbox' name='42'>", "Title", "", "Date", "Report"]],
            recordsFiltered: 1,
        }) }),
    } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const gridOptions = grids[0].options;
    const { rows } = await getRows(gridOptions.datasource, {});
    const data = rows[0];
    const checkboxRenderer = new gridOptions.columnDefs[0].cellRenderer();
    checkboxRenderer.init({ data });
    const checkbox = checkboxRenderer.gui.querySelector(".viewed-checkbox");
    assert.equal(checkbox.checked, false);

    window.MediaViewerTable.updateViewed("movies", { "42": true }, "pending");
    checkboxRenderer.refresh({ data });
    assert.equal(checkboxRenderer.gui.querySelector(".viewed-checkbox"), checkbox);
    assert.equal(checkbox.checked, true);
    assert.equal(checkbox.disabled, true);

    window.MediaViewerTable.updateViewed("movies", { "42": true }, "failed");
    checkboxRenderer.refresh({ data });
    assert.equal(checkboxRenderer.gui.querySelector(".viewed-checkbox"), checkbox);
    assert.equal(checkbox.checked, false);
    assert.equal(checkbox.disabled, false);

    window.MediaViewerTable.updateViewed("movies", { "42": true }, "pending");
    window.MediaViewerTable.updateViewed("movies", { "42": false }, "saved");
    checkboxRenderer.refresh({ data });
    assert.equal(checkboxRenderer.gui.querySelector(".viewed-checkbox"), checkbox);
    assert.equal(checkbox.checked, false);
    assert.equal(checkbox.disabled, false);
    checkboxRenderer.destroy();
});

test("local collection sorts complete source before slicing requested range", async () => {
    const { host } = makeHost({ rows: [
        { id: "movie:1", cells: [{ html: "<a>Later</a>", hiddenSort: "2025-02-01" }, { html: "later", text: "later" }] },
        { id: "movie:2", cells: [{ html: "<a>Earlier</a>", hiddenSort: "2024-02-01" }, { html: "earlier", text: "earlier" }] },
        { id: "movie:3", cells: [{ html: "<a>Newest</a>", hiddenSort: "2026-02-01" }, { html: "newest", text: "newest" }] },
    ] });
    const { grids, window } = loadAdapter({ host, headers: ["Name", "Release Date"] });
    window.MediaViewerTable.collection([[1, "asc"]]);
    const result = await getRows(grids[0].options.datasource, {
        startRow: 1, endRow: 3, sortModel: [{ colId: "media-col-1", sort: "asc" }],
    });
    assert.deepEqual(Array.from(result.rows, (row) => row.__id), ["1", "3"]);
    assert.equal(result.total, 3);
});

test("requests retain source order and disable column sorting", async () => {
    const { host } = makeHost({
        headers: ["File Name", "Supporters", "Vote!"],
        rows: [
            { id: "request:9", cells: [{ html: "Z" }, { html: "3" }, { html: "<button>Vote</button>" }] },
            { id: "request:2", cells: [{ html: "A" }, { html: "2" }, { html: "<button>Vote</button>" }] },
        ],
    });
    const { grids, window } = loadAdapter({ host, headers: ["File Name", "Supporters", "Vote!"] });
    window.MediaViewerTable.requests();
    assert.equal(grids[0].options.columnDefs.some((column) => column.sortable), false);
    const result = await getRows(grids[0].options.datasource, {
        startRow: 0, endRow: 2, sortModel: [{ colId: "media-col-0", sort: "asc" }],
    });
    assert.deepEqual(Array.from(result.rows, (row) => row.__id), ["9", "2"]);
});

test("fallback retains source on missing AG Grid or createGrid failure", () => {
    const { host } = makeHost();
    const source = host.querySelector("#myTable");
    const { window, grids } = loadAdapter({ host, overrides: { createGridError: new Error("init failed") } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    assert.equal(grids.length, 1);
    assert.equal(host.querySelector("#myTable"), source);
    const missing = loadAdapter({ overrides: { window: { agGrid: null } } });
    const original = missing.host.querySelector("#myTable");
    missing.window.MediaViewerTable.catalog([], "ajaxmovierows");
    assert.equal(missing.host.querySelector("#myTable"), original);
});

test("dispose aborts requests, destroys only owned adapter, and action APIs report ownership", async () => {
    let resolveFetch;
    let requestSignal;
    const { api, grids, window } = loadAdapter({ overrides: {
        fetch: (url, options) => { requestSignal = options.signal; return new Promise((resolve) => { resolveFetch = resolve; }); },
    } });
    window.MediaViewerTable.catalog([], "ajaxmovierows");
    const instance = grids[0];
    let callbacks = 0;
    instance.options.datasource.getRows({
        startRow: 0, endRow: 50, sortModel: [], filterModel: {},
        successCallback() { callbacks += 1; }, failCallback() { callbacks += 1; },
    });
    assert.equal(window.MediaViewerTable.updateViewed("movies", { "42": true }, "pending"), true);
    assert.equal(window.MediaViewerTable.updateViewed("media_files", { "42": true }, "pending"), false);
    assert.equal(window.MediaViewerTable.updateAction("movie", "42", "report", { messageHtml: "Reported" }), true);
    assert.equal(window.MediaViewerTable.updateAction("request", "42", "vote", { votes: 4 }), false);
    window.MediaViewerTable.dispose(instance.root);
    window.MediaViewerTable.dispose(instance.root);
    assert.equal(requestSignal.aborted, true);
    assert.equal(api.destroyed, 1);
    resolveFetch?.({ ok: true, json: async () => ({ data: [], recordsFiltered: 0 }) });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(callbacks, 0);
});
