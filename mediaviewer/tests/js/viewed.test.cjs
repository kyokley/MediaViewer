const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../static/assets/mediaviewer.js"), "utf8");

function setup() {
    const boxes = {};
    const alerts = [];
    const requests = [];
    const saved = [];
    const $ = (selector) => ({
        html(text) { if (text) saved.push(selector); },
        attr() {},
        fadeOut(_, done) { done(); },
    });
    $.ajax = (options) => requests.push(options);
    const page = {
        window: {}, $, jQuery: $,
        document: { getElementsByName: (id) => [boxes[id]] },
        alert: (message) => alerts.push(message),
    };
    vm.runInNewContext(source, page);
    return { page, boxes, alerts, requests, saved };
}

function checkbox(checked) {
    return {
        checked, disabled: false,
        setAttribute(name) { this[name] = true; },
        removeAttribute(name) { this[name] = false; },
    };
}

for (const [handler, key] of [["ajaxMovieCheckBox", "movies"], ["ajaxTVCheckBox", "media_files"]]) {
    for (const checked of [true, false]) {
        test(`${key}: failed update to ${checked} can be retried`, () => {
            const { page, boxes, requests, alerts, saved } = setup();
            const box = checkbox(checked);
            boxes[17] = box;
            page[handler](["17"], true);
            assert.equal(box.disabled, true);
            requests[0].error({ status: 503, responseText: "Unavailable" });
            assert.equal(box.disabled, false);
            assert.equal(box.checked, !checked);
            assert.equal(alerts.length, 1);
            assert.deepEqual(saved, []);

            box.checked = checked;
            page[handler](["17"], true);
            const data = JSON.parse(requests[1].data);
            assert.equal(data[key][17], checked);
            requests[1].success({ errmsg: "", data });
            assert.equal(box.disabled, false);
            assert.equal(box.checked, checked);
            assert.deepEqual(saved, ["#saved-17"]);
        });
    }
}

test("a rejected update restores the original selection", () => {
    const { page, boxes, requests, alerts } = setup();
    boxes[17] = checkbox(true);
    page.ajaxMovieCheckBox(["17"], true);
    requests[0].success({ errmsg: "Not saved" });
    assert.deepEqual(alerts, ["Not saved"]);
    assert.equal(boxes[17].disabled, false);
    assert.equal(boxes[17].checked, false);
});

test("a delayed response skips removed and replaced rows", () => {
    const { page, boxes, requests, saved } = setup();
    for (const id of [1, 2, 3]) boxes[id] = checkbox(true);
    page.ajaxTVCheckBox(["1", "2", "3"], true);
    delete boxes[1];
    boxes[2] = checkbox(false);
    boxes[2].disabled = true;
    requests[0].success({ errmsg: "", data: JSON.parse(requests[0].data) });
    assert.equal(boxes[2].disabled, true);
    assert.equal(boxes[3].disabled, false);
    assert.deepEqual(saved, ["#saved-3"]);
});

test("an empty response allows another attempt", () => {
    const { page, boxes, requests, alerts } = setup();
    boxes[17] = checkbox(false);
    page.ajaxTVCheckBox(["17"], false);
    requests[0].success();
    assert.equal(boxes[17].checked, true);
    assert.equal(boxes[17].disabled, false);
    assert.equal(alerts.length, 1);
});

test("bulk updates skip pending rows and roll back only changed rows", () => {
    const { page, boxes, requests } = setup();
    boxes[1] = checkbox(false);
    boxes[2] = checkbox(true);
    boxes[3] = checkbox(false);
    boxes[3].disabled = true;
    const select = (selector) => {
        assert.equal(selector, ".viewed-checkbox:enabled");
        return {
            each(callback) {
                for (const [id, box] of Object.entries(boxes)) {
                    box.name = id;
                    if (!box.disabled) callback.call(box);
                }
            },
        };
    };
    const buttons = page.dataTableConfig(select, [], "ajaxtvshows", "/").buttons;
    buttons[1].action();
    assert.deepEqual(JSON.parse(requests[0].data).media_files, { 1: true });
    assert.equal(boxes[1].disabled, true);
    requests[0].error({ status: 503, responseText: "Unavailable" });
    assert.equal(boxes[1].checked, false);
    assert.equal(boxes[1].disabled, false);
    assert.equal(boxes[2].checked, true);
    assert.equal(boxes[3].disabled, true);
});
