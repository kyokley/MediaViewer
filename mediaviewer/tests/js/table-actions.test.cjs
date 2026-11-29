const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
  `${__dirname}/../../static/assets/mediaviewer.js`,
  "utf8",
);

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing function ${name}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function setup({ bridge, boxes = {}, ids = {}, jq = {} } = {}) {
  const calls = [];
  const requests = [];
  const document = {
    getElementsByName(name) { return boxes[name] ? [boxes[name]] : []; },
    getElementById(id) { return ids[id] || null; },
  };
  const jQuery = Object.assign(function () {
    return {
      html() { return this; },
      attr() { return this; },
      fadeOut(_duration, callback) { callback(); return this; },
      parent() { return this; },
      closest() { return this; },
      addClass() { return this; },
      removeClass() { return this; },
    };
  }, { ajax(options) { requests.push(options); } }, jq);
  const context = {
    document,
    window: { MediaViewerTable: bridge },
    jQuery,
    $: jQuery,
    csrf_token: "csrf",
    alert(message) { calls.push(["alert", message]); },
  };
  const names = [
    "ajaxMovieCheckBox", "ajaxTVCheckBox", "_ajaxCheckBox",
    "setViewedFallbackDisabled", "callAjaxVote", "callDoneButton",
    "callGiveUpButton", "reportButtonClick",
  ];
  vm.runInNewContext(names.map(extractFunction).join("\n"), context);
  return { context, calls, requests };
}

test("viewed handlers bridge pending/saved direct booleans and group names", () => {
  const bridgeCalls = [];
  const bridge = { updateViewed(...args) { bridgeCalls.push(args); return true; } };
  const { context, requests } = setup({
    bridge,
    boxes: { 10: { checked: true, disabled: false }, 20: { checked: false, disabled: false } },
  });
  context.ajaxMovieCheckBox(["10"], false);
  assert.deepEqual(JSON.parse(JSON.stringify(bridgeCalls[0])), ["movies", { 10: true }, "pending"]);
  requests[0].success({ errmsg: "", data: { movies: { 10: false } } });
  assert.deepEqual(JSON.parse(JSON.stringify(bridgeCalls[1])), ["movies", { 10: false }, "saved"]);
  context.ajaxTVCheckBox(["20"], true);
  assert.deepEqual(JSON.parse(JSON.stringify(bridgeCalls[2])), ["media_files", { 20: false }, "pending"]);
  assert.equal(requests.length, 2);
});

test("viewed application and HTTP failures bridge rollback with offscreen DOM", () => {
  const bridgeCalls = [];
  const bridge = { updateViewed(...args) { bridgeCalls.push(args); return true; } };
  const { context, requests } = setup({ bridge });
  context._ajaxCheckBox({ movies: { 1: true } }, "movie", false);
  requests[0].success({ errmsg: "rejected" });
  context._ajaxCheckBox({ media_files: { 2: false } }, "media_file", false);
  requests[1].error({ status: 500, responseText: "failed" });
  assert.deepEqual(bridgeCalls.map((call) => [call[0], call[2]]), [
    ["movies", "pending"], ["movies", "failed"],
    ["media_files", "pending"], ["media_files", "failed"],
  ]);
});

test("missing and disabled viewed inputs do not POST; detail fallback tolerates missing DOM", () => {
  const { context, requests } = setup({ boxes: { 2: { checked: false, disabled: true } } });
  context.ajaxMovieCheckBox(["missing"], false);
  context.ajaxTVCheckBox(["2"], true);
  assert.equal(requests.length, 0);

  context._ajaxCheckBox({ movies: { 3: true } }, "movie", true);
  assert.equal(requests.length, 1);
  requests[0].success({ errmsg: "", data: { movies: { 3: true } } });
});

test("request and report actions route stable entity/id and results to bridge", () => {
  const actionCalls = [];
  const bridge = { updateAction(...args) { actionCalls.push(args); return true; } };
  const { context, requests } = setup({ bridge });
  context.callAjaxVote("req-4");
  requests[0].success({ requestid: "req-4", numberOfVotes: 7 });
  context.callDoneButton("req-4");
  requests[1].success({ errmsg: "", requestid: "req-4", message: "<b>Done</b>" });
  context.callGiveUpButton("req-5");
  requests[2].success({ errmsg: "", requestid: "req-5", message: "<i>Given up</i>" });
  context.reportButtonClick("movie-8", "movie");
  requests[3].success({ errmsg: "", reportid: "movie-8" });
  assert.deepEqual(JSON.parse(JSON.stringify(actionCalls)), [
    ["request", "req-4", "vote", { messageHtml: "Thanks for voting!", votes: 7 }],
    ["request", "req-4", "done", { messageHtml: "<b>Done</b>" }],
    ["request", "req-5", "giveup", { messageHtml: "<i>Given up</i>" }],
    ["movie", "movie-8", "report", { messageHtml: "Report Submitted" }],
  ]);
});

test("unsupported/detail action fallback tolerates unmounted targets", () => {
  const { context, requests } = setup();
  context.callAjaxVote("req");
  requests[0].success({ requestid: "req", numberOfVotes: 3 });
  context.callDoneButton("req");
  requests[1].success({ errmsg: "", requestid: "req", message: "Done" });
  context.callGiveUpButton("req");
  requests[2].success({ errmsg: "", requestid: "req", message: "Give up" });
  context.reportButtonClick("mf-3", "media_file");
  requests[3].success({ errmsg: "", reportid: "mf-3" });
});
