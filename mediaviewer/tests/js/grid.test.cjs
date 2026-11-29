const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const root = `${__dirname}/../../..`;
const runtimePath = `${root}/mediaviewer/static/assets/media-grid.js`;

function makeNode({ id = "", tagName = "DIV", textContent = "", innerHTML = "" } = {}) {
    const listeners = new Map();
    return {
        id, tagName, nodeType: tagName === "#text" ? 3 : 1,
        textContent, innerHTML, children: [], childNodes: [], parentNode: null,
        classList: { contains: () => false, add() {}, remove() {} },
        addEventListener(type, callback) { listeners.set(type, callback); },
        removeEventListener(type, callback) {
            if (listeners.get(type) === callback) listeners.delete(type);
        },
        dispatch(type) { listeners.get(type)?.(); },
        querySelector(selector) { return this.children.find((node) => node.selector === selector) || null; },
        querySelectorAll(selector) { return this.children.filter((node) => node.selector === selector); },
        appendChild(node) {
            if (node.nodeType === 1) this.children.push(node);
            this.childNodes.push(node);
            node.parentNode = this;
            return node;
        },
        replaceChildren() {
            this.children.forEach((node) => { node.parentNode = null; });
            this.children = [];
            this.childNodes.forEach((node) => { node.parentNode = null; });
            this.childNodes = [];
        },
        insertBefore(node, reference) {
            const index = reference ? this.childNodes.indexOf(reference) : -1;
            this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
            if (node.nodeType === 1) this.children.push(node);
            node.parentNode = this;
            return node;
        },
        remove() {
            if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
            if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
            this.parentNode = null;
        },
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        contains(node) { return node === this || this.children.includes(node); },
        getAttribute(name) { return this[name] || null; },
    };
}

function makeHost({ headers = ["Name", "Actions"], rows = [] } = {}) {
    const host = makeNode({ id: "media-grid" });
    const table = makeNode({ id: "myTable", tagName: "TABLE" });
    const headerNodes = headers.map((value) => {
        const header = makeNode({ tagName: "TH", textContent: typeof value === "string" ? value : value.text });
        header.classList.contains = (name) => name === "nosort" && Boolean(value.nosort);
        return header;
    });
    const rowNodes = rows.map((cells) => {
        const row = makeNode({ tagName: "TR" });
        row.cells = cells.map((cell) => {
            const node = makeNode({
                tagName: "TD",
                innerHTML: typeof cell === "string" ? cell : cell.html,
                textContent: typeof cell === "string" ? cell : cell.html,
            });
            if (typeof cell !== "string" && cell.sortKey) node.setAttribute("data-sort", cell.sortKey);
            return node;
        });
        row.querySelectorAll = (selector) => selector === "td" ? row.cells : [];
        return row;
    });
    table.querySelectorAll = (selector) => {
        if (selector === "thead th") return headerNodes;
        if (selector === "tbody tr") return rowNodes;
        if (selector === "tbody tr td") return rowNodes.flatMap((row) => row.cells);
        return [];
    };
    table.querySelector = (selector) => selector === "tbody" ? table.tbody : null;
    table.tbody = makeNode({ tagName: "TBODY" });
    table.tbody.children = rowNodes;
    host.appendChild(table);
    host.querySelector = (selector) => selector === "table#myTable" ? host.children.find((node) => node.id === "myTable") || null : null;
    host.querySelectorAll = (selector) => selector === "table#myTable" ? [host.querySelector(selector)].filter(Boolean) : [];
    return { host, table, headerNodes, rowNodes };
}

function makeStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
    };
}

function loadGridRuntime({ host = makeHost().host, overrides = {} } = {}) {
    const grids = [];
    const observers = [];
    class GridMock {
        constructor(config) {
            this.config = config;
            this.renderCalls = [];
            this.destroyCalls = 0;
            grids.push(this);
        }
        render(host) {
            this.renderCalls.push(host);
            this.sourceTableAtRender = host.querySelector("table#myTable");
            this.rendered = host.childNodes.length === 0;
            return this;
        }
        destroy() {
            this.destroyCalls += 1;
        }
    }
    GridMock.html = (value) => ({ trustedHTML: value });
    class ObserverMock {
        constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
        observe(target, options) { this.target = target; this.options = options; }
        disconnect() { this.disconnected = true; }
    }
    const fetchCalls = [];
    const fetch = overrides.fetch || (async (url, options) => {
        fetchCalls.push({ url, options });
        return { ok: true, json: async () => ({ data: [], recordsFiltered: 0 }) };
    });
    const window = {
        gridjs: { Grid: GridMock, html: GridMock.html },
        MutationObserver: ObserverMock,
        location: { pathname: "/mediaviewer/test/", href: "http://localhost/mediaviewer/test/" },
        MediaViewerUI: { configurePopovers() {} },
        htmx: { process() {} },
        ...overrides.window,
    };
    const document = overrides.document || { getElementById(id) { return id === "media-grid" ? host : null; } };
    const context = vm.createContext({
        window, document, MutationObserver: ObserverMock,
        URL, URLSearchParams, AbortController, console,
        fetch,
    });
    vm.runInContext(fs.readFileSync(runtimePath, "utf8"), context, { filename: runtimePath });
    return { grids, window, document, host, fetchCalls, observers };
}

test("Grid runtime exposes the page-specific public lifecycle API", () => {
    const { window } = loadGridRuntime();
    assert.deepEqual(Object.keys(window.MediaViewerGrid).sort(), [
        "catalog", "collection", "dispose", "requests",
    ]);
});

test("catalog encodes legacy search, pagination, sorting, and response totals", async () => {
    const { window, grids } = loadGridRuntime({ overrides: {
        fetch: async () => ({ ok: true, json: async () => ({ data: [["<b>Title</b>"]], recordsFiltered: 8 }) }),
    } });
    window.MediaViewerGrid.catalog([[2, "desc"]], "ajaxtvshows", "genre 1");
    assert.equal(grids.length, 1);
    const config = grids[0].config;
    const baseUrl = "/mediaviewer/ajax/ajaxtvshows/genre%201/";
    const initial = new URL(config.server.url, "http://localhost");
    assert.equal(initial.pathname, baseUrl);
    assert.equal(initial.searchParams.get("order[0][column]"), "2");
    assert.equal(initial.searchParams.get("order[0][dir]"), "desc");
    assert.equal(config.pagination.limit, 15);
    const searchUrl = config.search.server.url(config.server.url, "drama & sci-fi");
    const search = new URL(searchUrl, "http://localhost");
    assert.equal(search.pathname, "/mediaviewer/ajax/ajaxtvshows/genre%201/");
    assert.equal(search.searchParams.get("search[value]"), "drama & sci-fi");
    assert.equal(search.searchParams.get("start"), "0");
    assert.equal(search.searchParams.get("length"), "15");
    const pageUrl = config.pagination.server.url(config.server.url, 2, 15);
    const page = new URL(pageUrl, "http://localhost");
    assert.equal(page.searchParams.get("start"), "30");
    assert.equal(page.searchParams.get("length"), "15");
    const sortUrl = config.sort.server.url(config.server.url, [{ index: 2, direction: -1 }]);
    const sort = new URL(sortUrl, "http://localhost");
    assert.equal(sort.searchParams.get("order[0][column]"), "2");
    assert.equal(sort.searchParams.get("order[0][dir]"), "desc");
    const firstPage = new URL(config.pagination.server.url(config.server.url, 0, 15), "http://localhost");
    assert.equal(firstPage.searchParams.get("start"), "0");
    const ascending = new URL(config.sort.server.url(config.server.url, [{ index: 1, direction: 1 }]), "http://localhost");
    assert.equal(ascending.searchParams.get("order[0][dir]"), "asc");
    const mapped = await config.server.data({ url: sortUrl, signal: config.server.signal });
    assert.equal(mapped.total, 8);
    assert.equal(mapped.data[0][0].trustedHTML, "<b>Title</b>");
});

test("Grid render receives an empty host even when server markup has whitespace", () => {
    const { host } = makeHost();
    host.childNodes.push({ nodeType: 3, textContent: "\n  " });
    const { window, grids } = loadGridRuntime({ host });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    assert.equal(grids[0].rendered, true);
    assert.equal(host.childNodes.length, 0);
});

test("catalog sort-disabled headers remain disabled", () => {
    const { host } = makeHost({ headers: ["Name", { text: "Actions", nosort: true }] });
    const { window, grids } = loadGridRuntime({ host });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const config = grids[0].config;
    const actionsColumn = config.columns[1];
    assert.ok(actionsColumn.sort === false || actionsColumn.sort?.enabled === false);
});

test("HTML column labels have explicit unique Grid identifiers", () => {
    const { window, grids } = loadGridRuntime();
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const ids = Array.from(grids[0].config.columns, (column) => column.id);
    assert.ok(ids.every((id) => typeof id === "string" && id.length > 0));
    assert.equal(new Set(ids).size, ids.length);
});

test("local sort comparisons survive Grid's signed integer coercion", () => {
    const { window, grids } = loadGridRuntime();
    window.MediaViewerGrid.collection([]);
    const compare = grids[0].config.columns[1].sort.compare;
    assert.ok((compare({ sortKey: "2020-01-02" }, { sortKey: "2022-03-04" }) | 0) < 0);
    assert.ok((compare({ sortKey: "1000000000000" }, { sortKey: "2000000000000" }) | 0) < 0);
});

test("collection renders trusted source markup and does not enable remote or paged data", () => {
    const { host } = makeHost({ rows: [["<a id='vote-1' href='/vote/1'>Vote</a>"]] });
    const { window, grids } = loadGridRuntime({ host });
    window.MediaViewerGrid.collection([]);
    const config = grids[0].config;
    assert.equal(config.sort, true);
    assert.equal(config.server, undefined);
    assert.ok(config.pagination === false || config.pagination?.enabled === false);
    assert.ok(config.search === false || config.search?.enabled === false);
    assert.equal(config.data[0][0].html, "<a id='vote-1' href='/vote/1'>Vote</a>");
    assert.equal(config.columns[0].formatter(config.data[0][0]).trustedHTML, "<a id='vote-1' href='/vote/1'>Vote</a>");
});

test("init is idempotent, removes source table, and dispose is repeatable", () => {
    const { host } = makeHost();
    const source = host.querySelector("table#myTable");
    const disposed = [];
    const { window, grids } = loadGridRuntime({
        host,
        overrides: { window: { MediaViewerUI: { configurePopovers() {}, dispose: (node) => disposed.push(node) } } },
    });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    assert.equal(grids.length, 1);
    assert.equal(host.querySelector("table#myTable"), null);
    assert.equal(grids[0].sourceTableAtRender, null);
    assert.ok(disposed.includes(source));
    window.MediaViewerGrid.dispose(host);
    window.MediaViewerGrid.dispose(host);
    assert.equal(grids[0].destroyCalls, 1);
    assert.equal(grids[0].config.server.signal.aborted, true);
});

test("missing Grid library leaves the server-rendered source table intact", () => {
    const { host } = makeHost();
    const { window, grids } = loadGridRuntime({ host, overrides: { window: { gridjs: undefined } } });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    assert.equal(grids.length, 0);
    assert.ok(host.querySelector("table#myTable"));
});

test("late server response after disposal cannot repopulate a stale grid", async () => {
    const { host } = makeHost();
    let resolveFetch;
    const pendingFetch = new Promise((resolve) => { resolveFetch = resolve; });
    const { window, grids } = loadGridRuntime({ host, overrides: { fetch: () => pendingFetch } });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const response = grids[0].config.server.data({
        url: grids[0].config.server.url,
        signal: grids[0].config.server.signal,
    });
    window.MediaViewerGrid.dispose(host);
    resolveFetch({ ok: true, json: async () => ({ data: [["stale"]], recordsFiltered: 1 }) });
    const result = await response;
    assert.equal(result.data.length, 0);
    assert.equal(result.total, 0);
});

test("overlapping server requests return newest result when older request rejects late", async () => {
    const pending = [];
    const { window, grids } = loadGridRuntime({ overrides: {
        fetch: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    } });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const server = grids[0].config.server;
    const older = server.data({ url: `${server.url}&request=A`, signal: server.signal });
    const newer = server.data({ url: `${server.url}&request=B`, signal: server.signal });
    assert.equal(pending.length, 2);

    pending[1].resolve({ ok: true, json: async () => ({ data: [["newest B"]], recordsFiltered: 20 }) });
    const newestResult = await newer;
    pending[0].reject(new Error("older A failed late"));
    const olderCompletion = await older;

    for (const result of [newestResult, olderCompletion]) {
        assert.equal(result.data[0][0].trustedHTML, "newest B");
        assert.equal(result.total, 20);
    }
});

test("overlapping server requests return newest result when older success arrives late", async () => {
    const pending = [];
    const { window, grids } = loadGridRuntime({ overrides: {
        fetch: () => new Promise((resolve) => pending.push(resolve)),
    } });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const server = grids[0].config.server;
    const older = server.data({ url: `${server.url}&request=A`, signal: server.signal });
    const newer = server.data({ url: `${server.url}&request=B`, signal: server.signal });
    pending[1]({ ok: true, json: async () => ({ data: [["newest B"]], recordsFiltered: 20 }) });
    const newestResult = await newer;
    pending[0]({ ok: true, json: async () => ({ data: [["stale A"]], recordsFiltered: 3 }) });
    const olderCompletion = await older;

    for (const result of [newestResult, olderCompletion]) {
        assert.equal(result.data[0][0].trustedHTML, "newest B");
        assert.equal(result.total, 20);
    }
});

test("server requests persist the URL search and page, including empty search", async () => {
    const pagePath = "/mediaviewer/test/";
    const identity = "/mediaviewer/ajax/ajaxmovierows/";
    const key = `mediaviewer:grid:${pagePath}:${identity}`;
    const localStorage = makeStorage({ [key]: JSON.stringify({ search: "restored", page: 2 }) });
    const { window, grids } = loadGridRuntime({ overrides: { window: { localStorage } } });
    window.MediaViewerGrid.catalog([], "ajaxmovierows");
    const config = grids[0].config;
    const server = config.server;
    assert.equal(config.search.keyword, "restored");
    const initialUrl = new URL(server.url, "http://localhost");
    assert.equal(initialUrl.searchParams.get("search[value]"), "");
    assert.equal(initialUrl.searchParams.get("start"), "30");

    await server.data({ url: server.url, signal: server.signal });
    let state = JSON.parse(localStorage.getItem(key));
    assert.equal(state.search, "");
    assert.equal(state.page, 2);

    const typedUrl = config.search.server.url(server.url, "typed");
    await server.data({ url: typedUrl, signal: server.signal });
    assert.equal(JSON.parse(localStorage.getItem(key)).search, "typed");
    await server.data({ url: server.url, signal: server.signal });
    state = JSON.parse(localStorage.getItem(key));
    assert.equal(state.search, "");
    assert.equal(state.page, 2);

    const pageUrl = config.pagination.server.url(server.url, 1, 15);
    await server.data({ url: pageUrl, signal: server.signal });
    state = JSON.parse(localStorage.getItem(key));
    assert.equal(state.search, "");
    assert.equal(state.page, 1);
});

test("static collection sort comparator uses hidden ISO sort keys, not cell HTML", () => {
    const { host } = makeHost({ rows: [
        [{ html: "<time>Later</time>", sortKey: "2025-02-01" }],
        [{ html: "<time>Earlier</time>", sortKey: "2024-02-01" }],
    ] });
    const { window, grids } = loadGridRuntime({ host });
    window.MediaViewerGrid.collection([]);
    const config = grids[0].config;
    const compare = config.columns[0].sort.compare;
    assert.ok(compare(config.data[0][0], config.data[1][0]) > 0);
});

test("disposed render observer ignores stale mutations", () => {
    const calls = { htmx: 0, popovers: 0 };
    const { host } = makeHost();
    const { window, observers } = loadGridRuntime({
        host,
        overrides: { window: {
            MediaViewerUI: { configurePopovers: () => calls.popovers++, dispose() {} },
            htmx: { process: () => calls.htmx++ },
        } },
    });
    window.MediaViewerGrid.collection([]);
    window.MediaViewerGrid.dispose(host);
    observers[0].callback([{ removedNodes: [] }]);
    assert.equal(observers[0].disconnected, true);
    assert.deepEqual(calls, { htmx: 0, popovers: 0 });
});

test("requests view disables sorting, searching, and pagination while preserving source row HTML", () => {
    const { host } = makeHost({ rows: [["<input id='vote-1' name='1'>"]] });
    const { window, grids } = loadGridRuntime({ host });
    window.MediaViewerGrid.requests();
    const config = grids[0].config;
    assert.equal(config.sort, false);
    assert.ok(config.search === false || config.search?.enabled === false);
    assert.ok(config.pagination === false || config.pagination?.enabled === false);
    assert.equal(config.data[0][0].trustedHTML, "<input id='vote-1' name='1'>");
});
