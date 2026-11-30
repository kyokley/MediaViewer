const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../../static/assets/theme.js"), "utf8");
const template = fs.readFileSync(path.join(__dirname, "../../templates/mediaviewer/settings.html"), "utf8");
const home = fs.readFileSync(path.join(__dirname, "../../templates/mediaviewer/home.html"), "utf8");
const navigation = fs.readFileSync(path.join(__dirname, "../../static/assets/navigation.js"), "utf8");
const request = fs.readFileSync(path.join(__dirname, "../../templates/mediaviewer/request.html"), "utf8");

function setup(preference, systemDark, legacy = false) {
    const classes = new Set();
    const root = {
        dataset: { theme: preference },
        classList: {
            toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
        },
    };
    const mediaListeners = [];
    const media = {
        matches: systemDark,
        ...(legacy
            ? { addListener(listener) { mediaListeners.push(listener); } }
            : { addEventListener(name, listener) { mediaListeners.push(listener); } }),
    };
    const document = {
        documentElement: root,
        querySelectorAll() { return []; },
    };
    const window = { matchMedia: () => media };
    if (media === null) delete window.matchMedia;
    vm.runInNewContext(source, { window, document });
    return { root, classes, media, mediaListeners, theme: window.MediaViewerTheme };
}

test("system preference resolves to light and follows live changes both ways", () => {
    const state = setup("system", false);
    assert.equal(state.root.dataset.theme, "system");
    assert.equal(state.root.dataset.bsTheme, "light");
    assert.equal(state.classes.has("light"), true);
    assert.equal(state.classes.has("dark"), false);
    state.media.matches = true;
    state.mediaListeners[0]();
    assert.equal(state.root.dataset.bsTheme, "dark");
    assert.equal(state.classes.has("dark"), true);
    assert.equal(state.classes.has("light"), false);
    state.media.matches = false;
    state.mediaListeners[0]();
    assert.equal(state.root.dataset.bsTheme, "light");
});

test("system preference initially resolves to dark", () => {
    assert.equal(setup("system", true).root.dataset.bsTheme, "dark");
});

for (const preference of ["light", "dark"]) {
    test(`explicit ${preference} preference ignores system changes`, () => {
        const state = setup(preference, preference !== "dark");
        state.media.matches = !state.media.matches;
        state.mediaListeners[0]();
        state.media.matches = !state.media.matches;
        state.mediaListeners[0]();
        assert.equal(state.root.dataset.bsTheme, preference);
    });
}

test("apply resolves HTMX preference transitions", () => {
    const state = setup("dark", false);
    state.theme.apply("system");
    assert.equal(state.root.dataset.theme, "system");
    assert.equal(state.root.dataset.bsTheme, "light");
    state.media.matches = true;
    state.mediaListeners[0]();
    assert.equal(state.root.dataset.bsTheme, "dark");
    state.theme.apply("light");
    assert.equal(state.root.dataset.bsTheme, "light");
    state.theme.apply("dark");
    assert.equal(state.root.dataset.bsTheme, "dark");
});

test("supports browsers without matchMedia and legacy media listeners", () => {
    const noMatchMediaWindow = {};
    const root = { dataset: { theme: "system" }, classList: { toggle() {} } };
    vm.runInNewContext(source, { window: noMatchMediaWindow, document: { documentElement: root, querySelectorAll() { return []; } } });
    assert.equal(root.dataset.bsTheme, "light");
    const legacy = setup("system", true, true);
    legacy.media.matches = false;
    legacy.mediaListeners[0]();
    assert.equal(legacy.root.dataset.bsTheme, "light");
});

test("templates wire the theme control and early, shared theme application", () => {
    const binge = template.slice(template.indexOf('<label>Binge Watch Mode:</label>'), template.indexOf('<label>Theme:</label>'));
    const theme = template.slice(template.indexOf('<label>Theme:</label>'), template.indexOf("{% if user.is_staff %}"));
    assert.doesNotMatch(binge, /system_theme_option/);
    assert.match(theme, /id="system_theme_option"/);
    assert.ok(home.indexOf('assets/theme.js') < home.indexOf("</head>"));
    assert.match(home, /data-theme="\{\{ theme \}\}"/);
    assert.match(navigation, /MediaViewerTheme\.apply\(target\.dataset\.theme/);
    assert.doesNotMatch(request, /class="[^"]*table-\{\{ theme \}\}/);
});
