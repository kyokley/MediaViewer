const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const root = `${__dirname}/../../..`;
const facadeSource = fs.readFileSync(
    `${root}/mediaviewer/static/assets/bootstrap6.js`,
    "utf8",
).replace("import(bootstrapUrl)", "window.__bootstrapImport(bootstrapUrl)");
const navigationSource = fs.readFileSync(
    `${root}/mediaviewer/static/assets/navigation.js`,
    "utf8",
);
const applicationSource = fs.readFileSync(
    `${root}/mediaviewer/static/assets/mediaviewer.js`,
    "utf8",
);

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function bootstrapMock() {
    const constructors = {};
    for (const name of ["Dialog", "Drawer", "Menu", "Popover", "Tooltip", "Alert"]) {
        const instances = new WeakMap();
        constructors[name] = {
            getInstance(element) {
                return instances.get(element) || null;
            },
            getOrCreateInstance(element, options) {
                let instance = instances.get(element);
                if (!instance) {
                    instance = {
                        options,
                        showCalls: 0,
                        disposeCalls: 0,
                        show() {
                            this.showCalls += 1;
                        },
                        dispose() {
                            this.disposeCalls += 1;
                            element.open = false;
                        },
                    };
                    instances.set(element, instance);
                }
                return instance;
            },
        };
    }
    return constructors;
}

function runFacade({ ready = "loading", bootstrapUrl = "/bootstrap.js", importer }) {
    const listeners = new Map();
    const root = {
        dataset: { theme: "dark" },
        querySelector() {
            return null;
        },
        querySelectorAll(selector) {
            return selector === "*" ? this.children || [] : this.popovers || [];
        },
        setAttribute() {},
        removeAttribute() {},
        contains() {
            return false;
        },
    };
    const errorMessage = { textContent: "" };
    const error = {
        hidden: true,
        classList: { add() {}, remove() {} },
        querySelector: () => errorMessage,
    };
    const indicator = { hidden: true };
    const html = { dataset: {}, classList: { toggle() {} } };
    const document = {
        readyState: ready,
        currentScript: { dataset: { bootstrapSrc: bootstrapUrl } },
        documentElement: html,
        cookie: "",
        title: "Test",
        addEventListener(type, callback) {
            listeners.set(type, callback);
        },
        getElementById(id) {
            return {
                "app-content": root,
                "navigation-error": error,
                "navigation-indicator": indicator,
            }[id] || null;
        },
        querySelector() {
            return null;
        },
    };
    const window = {
        location: { href: "http://localhost/mediaviewer/", origin: "http://localhost" },
        __bootstrapImport: importer,
        jQuery: null,
    };
    const context = vm.createContext({ window, document, URL, Promise, Set });
    vm.runInContext(facadeSource, context);
    return { context, document, error, errorMessage, indicator, listeners, root, window };
}

test("Bootstrap facade publishes immediately, configures popovers, and disposes dialogs synchronously", async () => {
    const loading = deferred();
    const fixture = runFacade({ importer: () => loading.promise });
    const { MediaViewerUI } = fixture.window;
    assert.ok(MediaViewerUI);
    assert.equal(fixture.window.bootstrap, undefined);
    assert.equal(typeof MediaViewerUI.showDialog, "function");

    const bundle = bootstrapMock();
    loading.resolve(bundle);
    await MediaViewerUI.ready;

    const dialog = { open: true };
    const drawer = { open: true };
    const image = { matches: (selector) => selector === ".img-preview" };
    const skip = { matches: () => false };
    fixture.root.children = [dialog, drawer];
    fixture.root.popovers = [image, skip];
    MediaViewerUI.showDialog(dialog);
    bundle.Drawer.getOrCreateInstance(drawer);
    MediaViewerUI.configurePopovers(fixture.root);
    MediaViewerUI.dispose(fixture.root);

    assert.equal(bundle.Dialog.getInstance(dialog).showCalls, 1);
    assert.equal(bundle.Dialog.getInstance(dialog).disposeCalls, 1);
    assert.equal(bundle.Drawer.getInstance(drawer).disposeCalls, 1);
    assert.equal(dialog.open, false);
    assert.equal(drawer.open, false);
    assert.equal(bundle.Popover.getInstance(image).options.placement, "auto");
    assert.equal(bundle.Popover.getInstance(image).options.html, true);
    assert.equal(bundle.Popover.getInstance(image).options.delay, 200);
    assert.equal(bundle.Popover.getInstance(skip).options, undefined);
});

test("navigation waits for Bootstrap readiness before mounting and reports import failure", async () => {
    const loading = deferred();
    const fixture = runFacade({ importer: () => loading.promise });
    vm.runInContext(navigationSource, fixture.context);
    let initializations = 0;
    fixture.window.MediaViewerNavigation.registerPageInit(() => {
        initializations += 1;
    });
    fixture.listeners.get("DOMContentLoaded")();
    assert.equal(initializations, 0);

    loading.reject(new Error("bundle unavailable"));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(initializations, 0);
    assert.equal(fixture.error.hidden, false);
    assert.match(fixture.errorMessage.textContent, /could not be initialized/);
    assert.equal(fixture.indicator.hidden, true);
});

test("navigation mounts once Bootstrap becomes ready", async () => {
    const loading = deferred();
    const fixture = runFacade({ importer: () => loading.promise });
    vm.runInContext(navigationSource, fixture.context);
    let initializations = 0;
    let configuredPopovers = 0;
    fixture.window.MediaViewerNavigation.registerPageInit(() => {
        initializations += 1;
    });
    fixture.listeners.get("DOMContentLoaded")();
    assert.equal(initializations, 0);

    const bundle = bootstrapMock();
    const configurePopover = bundle.Popover.getOrCreateInstance;
    bundle.Popover.getOrCreateInstance = function (...args) {
        configuredPopovers += 1;
        return configurePopover.apply(this, args);
    };
    fixture.root.popovers = [{ matches: () => true }];
    loading.resolve(bundle);
    await fixture.window.MediaViewerUI.ready;
    await Promise.resolve();
    assert.equal(initializations, 1);
    assert.equal(configuredPopovers, 1);
});

test("Slick carousel initialization and teardown use the Bootstrap-independent hook", () => {
    const applicationSource = fs.readFileSync(
        `${root}/mediaviewer/static/assets/mediaviewer.js`,
        "utf8",
    );
    assert.match(applicationSource, /\$\("#recent-carousel:not\(\.slick-initialized\)"\)\.slick\(/);
    assert.match(navigationSource, /\$\("#recent-carousel\.slick-initialized"\)\.slick\("unslick"\)/);
});

test("DataTables draw configures current-row popovers synchronously and rejects stale epochs", () => {
    const dataTableStart = applicationSource.indexOf("function dataTableConfig(");
    const tooltipsStart = applicationSource.indexOf("function configureTooltips(", dataTableStart);
    const requestsStart = applicationSource.indexOf("function prepareTableForRequests(", tooltipsStart);
    assert.ok(dataTableStart >= 0 && tooltipsStart > dataTableStart && requestsStart > tooltipsStart);
    const functions = applicationSource.slice(dataTableStart, requestsStart);
    const configuredRoots = [];
    const processedRoots = [];
    const window = {
        __mediaViewerPageEpoch: 7,
        MediaViewerUI: { configurePopovers: (root) => configuredRoots.push(root) },
        htmx: { process: (root) => processedRoots.push(root) },
    };
    const document = {};
    const context = vm.createContext({
        window,
        document,
        pageEpochCurrent: (epoch) => epoch === window.__mediaViewerPageEpoch,
        sleep: () => {
            throw new Error("draw callback must not defer popover setup");
        },
    });
    vm.runInContext(functions, context);

    const currentTable = {};
    const currentConfig = context.dataTableConfig(() => {}, [], "ajaxmovierows", "/rows/");
    currentConfig.drawCallback({ nTable: currentTable });
    assert.deepEqual(configuredRoots, [currentTable]);
    assert.deepEqual(processedRoots, [currentTable]);

    const staleTable = {};
    const staleConfig = context.dataTableConfig(() => {}, [], "ajaxmovierows", "/rows/");
    window.__mediaViewerPageEpoch += 1;
    staleConfig.drawCallback({ nTable: staleTable });
    assert.equal(configuredRoots.length, 1);
    assert.deepEqual(processedRoots, [currentTable, staleTable]);
});

test("native alert close handler posts once after repeated binding", () => {
    const listeners = new Map();
    const alert = {
        id: "alert-42",
        addEventListener(type, callback) {
            listeners.set(type, callback);
        },
        removeEventListener(type, callback) {
            if (listeners.get(type) === callback) listeners.delete(type);
        },
        dispatch(type) {
            listeners.get(type)?.();
        },
    };
    const document = { querySelectorAll: () => [alert] };
    const posts = [];
    const ajax = { ajax: (request) => posts.push(request) };
    const handler = applicationSource.match(/function bindAlertMessage\(\$\) \{[\s\S]*?\n\}/)?.[0];
    assert.ok(handler);
    const context = vm.createContext({ document, WeakMap });
    vm.runInContext(
        `var alertMessageHandlers = new WeakMap();\nvar closedAlertMessages = new WeakSet();\n${handler}`,
        context,
    );
    context.csrf_token = "csrf";
    context.bindAlertMessage(ajax);
    context.bindAlertMessage(ajax);
    alert.dispatch("closed.bs.alert");
    alert.dispatch("closed.bs.alert");

    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, "/mediaviewer/ajaxclosemessage/");
    assert.equal(posts[0].data.messageid, "alert-42");
    assert.equal(posts[0].data.csrfmiddlewaretoken, "csrf");
});
