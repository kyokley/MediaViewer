const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../../static/assets/b2player.js"), "utf8");
const styles = fs.readFileSync(path.join(__dirname, "../../static/assets/b2player.css"), "utf8");
const template = fs.readFileSync(path.join(__dirname, "../../templates/mediaviewer/b2player.html"), "utf8");
const tick = async () => { for (let index = 0; index < 12; index += 1) await Promise.resolve(); };
const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};
const spacebarEvent = (target, options = {}) => ({
    key: " ", target, ...options, prevented: false,
    preventDefault() { this.prevented = true; },
});

function createNode(tagName = "div") {
    const node = {
        tagName, childNodes: [], children: [], parentNode: null, style: {}, attributes: [],
        append(...nodes) { for (const node of nodes) this.appendChild(node); },
        appendChild(node) {
            node.remove?.();
            node.parentNode = this;
            this.childNodes.push(node);
            if (node.nodeType !== 8) this.children.push(node);
            return node;
        },
        insertBefore(node, reference) {
            node.remove?.();
            const index = reference ? this.childNodes.indexOf(reference) : -1;
            node.parentNode = this;
            this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
            if (node.nodeType !== 8) {
                const childIndex = reference ? this.children.indexOf(reference) : -1;
                this.children.splice(childIndex < 0 ? this.children.length : childIndex, 0, node);
            }
            return node;
        },
        remove() {
            if (!this.parentNode) return;
            const parent = this.parentNode;
            parent.childNodes = parent.childNodes.filter((child) => child !== this);
            parent.children = parent.children.filter((child) => child !== this);
            this.parentNode = null;
        },
        replaceWith(node) { this.parentNode?.insertBefore(node, this); this.remove(); },
        get nextSibling() {
            if (!this.parentNode) return null;
            const siblings = this.parentNode.childNodes;
            return siblings[siblings.indexOf(this) + 1] || null;
        },
        addEventListener(type, fn) { this.listeners ||= {}; this.listeners[type] = fn; },
        removeEventListener(type, fn) { if (this.listeners?.[type] === fn) delete this.listeners[type]; },
        dispatch(type, event = {}) { this.listeners?.[type]?.(event); },
        cloneNode() {
            const clone = createNode(tagName);
            for (const key of ["href", "rel", "type", "textContent"]) if (key in this) clone[key] = this[key];
            return clone;
        },
        setAttribute(name, value) { this.attributes.push({ name, value }); },
    };
    node.classList = { values: new Set(), add(value) { this.values.add(value); }, remove(...values) { values.forEach((value) => this.values.delete(value)); }, contains(value) { return this.values.has(value); } };
    return node;
}

function createPlayer(fetcher = async () => ({ ok: true, json: async () => ({ offset: null }) }), configPatch = {}, sharedRuntime = null) {
    const ids = ["player-status", "play-pause", "seek-back", "seek-forward", "start-over", "binge-toggle", "cast-video", "cast-captions-toggle", "picture-in-picture", "pip-timeline", "pip-current-time", "pip-duration", "pip-hover-time", "pip-mute", "pip-volume", "player-fullscreen"];
    const elements = Object.fromEntries(ids.map((id) => [id, {
        id, tagName: "BUTTON", textContent: id === "cast-captions-toggle" ? "Captions: Off" : id === "play-pause" ? "Play" : id === "pip-mute" ? "Mute" : "", attributes: id === "player-status" ? { "data-loading": "true" } : id === "cast-captions-toggle" ? { "aria-pressed": "false" } : id === "play-pause" ? { "aria-label": "Play video" } : id === "cast-video" ? { "aria-label": "Choose playback device", title: "Choose playback device" } : {}, listeners: {}, hidden: false, disabled: ["cast-captions-toggle", "play-pause", "cast-video"].includes(id), style: {}, value: id === "pip-volume" ? "1" : "0", max: id === "pip-volume" ? "1" : "0",
        classes: new Set(),
        classList: { toggle(name, enabled) { enabled ? this.owner.classes.add(name) : this.owner.classes.delete(name); }, add(name) { this.owner.classes.add(name); }, remove(...names) { names.forEach((name) => this.owner.classes.delete(name)); }, contains(name) { return this.owner.classes.has(name); } },
          querySelector(selector) { return this.children?.[selector] || (selector === ".b2-control-text" ? this.children?.[".b2-control-label"]?.querySelector(selector) : null); },
         addEventListener(type, fn) { this.listeners[type] = fn; },
         removeEventListener(type, fn) { if (this.listeners[type] === fn) delete this.listeners[type]; },
         dispatch(type, event = {}) { return this.listeners[type]?.(event); },
         remove() {
             if (!this.parentNode) return;
             const parent = this.parentNode;
             parent.childNodes = parent.childNodes.filter((child) => child !== this);
             parent.children = parent.children.filter((child) => child !== this);
             this.parentNode = null;
         },
         setAttribute(name, value) { this.attributes[name] = value; },
        removeAttribute(name) { delete this.attributes[name]; },
        click() { return this.listeners.click?.(); },
    }]));
    for (const element of Object.values(elements)) element.classList.owner = element;
    for (const id of ["play-pause", "cast-captions-toggle", "pip-mute", "binge-toggle", "cast-video", "picture-in-picture"]) {
        const element = elements[id];
        if (!element) continue;
        const label = { setAttribute() {} };
        label.querySelector = (selector) => selector === ".b2-control-text" ? label : null;
        Object.defineProperty(label, "textContent", {
            get() { return this._textContent; },
            set(value) {
                this._textContent = value;
                element.textContent = value;
                if (id === "play-pause" || id === "cast-video") {
                    element.iconClass = this.innerHTML.match(/<(?:i|svg)\b[^>]*class="([^"]+)"/)?.[1] || "";
                    element.iconAriaHidden = this.innerHTML.includes('aria-hidden="true"');
                }
            },
        });
        Object.defineProperty(label, "innerHTML", {
            get() { return this._innerHTML || ""; },
            set(value) {
                this._innerHTML = value;
                this.textContent = value.replace(/<[^>]*>/g, "").trim();
                if (id === "play-pause" || id === "cast-video") {
                    element.iconClass = value.match(/<(?:i|svg)\b[^>]*class="([^"]+)"/)?.[1] || "";
                    element.iconAriaHidden = value.includes('aria-hidden="true"');
                }
            },
        });
        label.textContent = id === "play-pause" ? "Play" : id === "cast-captions-toggle" ? "Captions: Off" : id === "pip-mute" ? "Mute" : "";
        element.children = {
            ".b2-control-label": label,
            ".b2-control-size": { textContent: "", hidden: true },
        };
    }
    const listeners = new Map();
    const textTrackListeners = {};
    const textTracks = {
        tracks: [], length: 0,
        addEventListener(type, fn) { textTrackListeners[type] = fn; },
        removeEventListener(type, fn) { if (textTrackListeners[type] === fn) delete textTrackListeners[type]; },
        item(index) { return this.tracks[index] || null; },
        dispatch(type) { textTrackListeners[type]?.(); },
        add(track) { this.tracks.push(track); this.length = this.tracks.length; this[this.length - 1] = track; },
        remove(track) {
            this.tracks = this.tracks.filter((item) => item !== track);
            this.length = this.tracks.length;
            for (let index = 0; index < this.length; index += 1) this[index] = this.tracks[index];
            delete this[this.length];
        },
    };
    const retryButton = { listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; }, click() { return this.listeners.click?.(); } };
    Object.defineProperty(elements["player-status"], "innerHTML", {
        set(value) {
            this._html = value;
            this.textContent = value.match(/class="visually-hidden">([^<]*)<\/span>/)?.[1] || value.replace(/<[^>]*>/g, "");
        },
        get() { return this._html; },
    });
    let statusText = elements["player-status"].textContent;
    Object.defineProperty(elements["player-status"], "textContent", {
        get() { return statusText; },
        set(value) {
            statusText = String(value);
            this._observer?.();
        },
    });
    Object.defineProperty(elements["play-pause"], "innerHTML", {
        set(value) {
            this._html = value;
            this.textContent = value.replace(/<[^>]*>/g, "").trim();
            this.iconClass = value.match(/class="([^"]+)"/)?.[1] || "";
            this.iconAriaHidden = value.includes('aria-hidden="true"');
        },
        get() { return this._html; },
    });
    const video = {
        currentTime: 0, duration: 100, paused: true, controls: true, disablePictureInPicture: false, muted: false, volume: 1, readyState: 0, children: [], loadCalls: 0,
        attributeValues: { controlslist: configPatch.controlslist || "noremoteplayback" },
        getAttribute(name) { return this.attributeValues[name] ?? null; },
        setAttribute(name, value) { this.attributeValues[name] = String(value); },
        removeAttribute(name) { delete this.attributeValues[name]; },
        textTracks,
        append(child) {
            child.remove = () => {
                this.children = this.children.filter((item) => item !== child);
                if (child.track) textTracks.remove(child.track);
            };
            this.children.push(child);
            if (child.tagName === "track") {
                child.track = { kind: child.kind, mode: "disabled", label: child.label, language: child.srclang };
                textTracks.add(child.track);
            }
        },
        querySelector(tag) { return this.children.find((child) => child.tagName === tag); },
        querySelectorAll(selector) { return this.children.filter((child) => selector.split(", ").includes(child.tagName)); },
        addEventListener(type, fn, options = {}) { const entries = listeners.get(type) || []; entries.push({ fn, once: options.once }); listeners.set(type, entries); },
        removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter((entry) => entry.fn !== fn)); },
        dispatch(type, event = {}) {
            if (type === "play") this.paused = false;
            if (type === "pause" || type === "ended") this.paused = true;
            if (type === "ended") this.currentTime = this.duration;
            const entries = listeners.get(type) || [];
            for (const entry of [...entries]) {
                entry.fn(event);
                if (entry.once) entries.splice(entries.indexOf(entry), 1);
            }
        },
        pause() { this.paused = true; this.dispatch("pause"); },
        play() {
            this.playCalls = (this.playCalls || 0) + 1;
            if (configPatch.localPlayThrows) throw new Error("secret local play error");
            if (configPatch.localPlayFailure) return Promise.reject(new Error("secret local play error"));
            if (this.currentTime >= this.duration) this.currentTime = 0;
            queueMicrotask(() => {
                this.dispatch("play");
                if (!this.paused) this.dispatch("playing");
            });
            return Promise.resolve();
        },
        load() { this.loadCalls += 1; queueMicrotask(() => textTracks.dispatch("change")); },
    };
    if (configPatch.airplaySupported) {
        video.pickerCalls = 0;
        video.webkitShowPlaybackTargetPicker = () => {
            video.pickerCalls += 1;
            if (configPatch.airplayPickerThrows && !video.pickerRetrySucceeded) throw new Error("secret AirPlay picker error");
        };
    }
    if (configPatch.airplayActive) video.webkitCurrentPlaybackTargetIsWireless = true;
    elements["b2-video"] = video;
    elements["b2-player-config"] = { textContent: JSON.stringify({
        media_url: "/media", progress_url: "/progress",
        viewed_url: "/viewed", guid: "guid-1", binge_mode: true, next_url: "/next", ...configPatch,
    }) };
    const main = createNode("main");
    const card = createNode("section");
    card.className = "b2-player-card";
    const frame = createNode("div");
    const timelineLabel = createNode("label");
    timelineLabel.hidden = false;
    timelineLabel.className = "b2-pip-timeline";
    elements["pip-timeline"].closest = () => timelineLabel;
    timelineLabel.appendChild(elements["pip-timeline"]);
    const volumeLabel = createNode("label");
    volumeLabel.hidden = false;
    volumeLabel.className = "b2-pip-volume";
    elements["pip-volume"].closest = () => volumeLabel;
    volumeLabel.appendChild(elements["pip-volume"]);
    const tools = createNode("div");
    const controlRow = createNode("div");
    const transportControls = createNode("div");
    transportControls.className = "b2-transport-controls";
    const optionControls = createNode("div");
    optionControls.className = "b2-option-controls";
    main.appendChild(card);
    const bingeControls = createNode("div");
    main.appendChild(bingeControls);
    const followingMainNode = createNode("aside");
    main.appendChild(followingMainNode);
    card.append(frame, tools);
    card.querySelector = (selector) => selector === ".b2-player-tools" ? tools : null;
    frame.appendChild(video);
    video.closest = (selector) => selector === ".b2-player-card" ? card : null;
    for (const id of ["player-status"]) frame.appendChild(elements[id]);
    tools.appendChild(timelineLabel);
    const afterTimeline = createNode("div");
    frame.appendChild(afterTimeline);
    tools.appendChild(controlRow);
    controlRow.append(transportControls, optionControls);
    for (const id of ["seek-back", "play-pause"]) {
        if (elements[id]) transportControls.appendChild(elements[id]);
    }
    optionControls.appendChild(volumeLabel);
    optionControls.appendChild(elements["pip-mute"]);
    for (const id of ["seek-forward"]) {
        if (elements[id]) transportControls.appendChild(elements[id]);
    }
    for (const id of ["cast-captions-toggle", "picture-in-picture", "cast-video"]) {
        if (elements[id]) optionControls.appendChild(elements[id]);
    }
    bingeControls.appendChild(elements["binge-toggle"]);
    bingeControls.appendChild(elements["start-over"]);
    optionControls.appendChild(elements["player-fullscreen"]);
    const afterTools = createNode("div");
    card.appendChild(afterTools);
    const documentNode = createNode("document");
    documentNode.defaultView = {
        CSS: { supports: () => false },
        getComputedStyle: () => ({ borderLeftWidth: "0px", borderRightWidth: "0px", paddingLeft: "0px", paddingRight: "0px", width: "16px" }),
    };
    timelineLabel.ownerDocument = documentNode;
    timelineLabel.getBoundingClientRect = () => ({ left: 100, width: 400 });
    elements["pip-timeline"].ownerDocument = documentNode;
    elements["pip-timeline"].getBoundingClientRect = () => ({ left: 110, right: 490, width: 380 });
    elements["pip-hover-time"].getBoundingClientRect = () => ({ width: 40 });
    const body = createNode("body");
    const head = createNode("head");
    const documentElement = createNode("html");
    documentElement.lang = "en";
    documentElement.className = "test-page";
    documentElement.attributes = [];
    documentElement.setAttribute = (name, value) => documentElement.attributes.push({ name, value });
    documentNode.appendChild(documentElement);
    documentElement.append(head, body);
    const stylesheet = createNode("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/static/player.css";
    const inaccessibleStylesheet = createNode("link");
    inaccessibleStylesheet.cloneNode = () => { throw new Error("cross-origin stylesheet"); };
    body.appendChild(main);
    const originalParent = card.parentNode;
    const originalNextSibling = card.nextSibling;
    const originalToolsNextSibling = tools.nextSibling;
    const originalTimelineNextSibling = timelineLabel.nextSibling;
    const originalVolumeNextSibling = volumeLabel.nextSibling;
    const pipWindow = configPatch.pipWindow || {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), styleSheets: [], createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; },
        closeCalls: 0, close() { this.closeCalls += 1; },
    };
    const requests = [];
    const intervals = new Map();
    let nextInterval = 1;
    const timeouts = new Map();
    let nextTimeout = 1;
    let now = 0;
    const advanceTimeouts = (milliseconds) => {
        const end = now + milliseconds;
        while (true) {
            const next = [...timeouts.entries()]
                .filter(([, timer]) => timer.at <= end)
                .sort((a, b) => a[1].at - b[1].at)[0];
            if (!next) break;
            const [id, timer] = next;
            timeouts.delete(id);
            now = timer.at;
            timer.fn();
        }
        now = end;
    };
    const navigations = [];
    const nextAnchorClicks = [];
    const documentListeners = {};
    const windowListeners = {};
    const makeMediaSession = (contentId) => ({
        media: { contentId, duration: configPatch.mediaDuration ?? 100, tracks: [] }, activeTrackIds: [], playerState: configPatch.remotePlayerState || "PLAYING",
        supportsCommand(command) { return command === "SEEK" ? !configPatch.seekUnsupported : command === "PAUSE" && !configPatch.pauseUnsupported; }, getEstimatedTime() { return configPatch.estimatedTime ?? 20; },
        addUpdateListener(fn) { this.updateListener = fn; }, removeUpdateListener(fn) { if (this.updateListener === fn) this.updateListener = null; },
        seek(request, success, failure) { this.seekCalls = (this.seekCalls || []); this.seekCalls.push(request); this.seekSuccess = success; this.seekFailureCallback = failure; if (configPatch.seekThrow) throw new Error("secret seek error"); if (configPatch.seekFailure) failure?.(); else if (!configPatch.seekPending) success?.(); },
        editTracksInfo(request, success, failure) { this.editCalls = (this.editCalls || []); this.editCalls.push(request); this.editSuccess = success; this.editFailureCallback = failure; if (configPatch.captionThrow) throw new Error("secret caption error"); if (configPatch.captionFailure) failure?.(); else if (!configPatch.captionPending) { this.activeTrackIds = request.activeTrackIds; success?.(); } },
        play(request, success, failure) { this.playCalls = (this.playCalls || []); this.playCalls.push(request); this.playSuccess = success; this.playFailureCallback = failure; if (configPatch.remotePlayThrow) throw new Error("secret remote play error"); if (configPatch.remotePlayFailure) failure?.(); else if (!configPatch.remotePlayPending) success?.(); },
        pause(request, success, failure) { this.pauseCalls = (this.pauseCalls || []); this.pauseCalls.push(request); this.pauseSuccess = success; this.pauseFailureCallback = failure; if (configPatch.remotePauseThrow) throw new Error("secret remote pause error"); if (configPatch.remotePauseFailure) failure?.(); else if (!configPatch.remotePausePending) success?.(); },
    });
    const castSession = { request: null, mediaSession: configPatch.currentCastMedia ? makeMediaSession(configPatch.currentCastMedia) : null,
        loadCalls: 0, getMediaSession() { return this.mediaSession; },
        emitMediaSession(mediaSession) {
            this.mediaSession = mediaSession;
            this.eventListeners["media-session"]?.({ mediaSession });
        },
        eventListeners: {},
        addEventListener(type, listener) { this.eventListeners[type] = listener; },
        removeEventListener(type, listener) { if (this.eventListeners[type] === listener) delete this.eventListeners[type]; },
        loadMedia(request) {
            if (configPatch.castLoadThrows) throw new Error("secret load error");
            this.loadCalls += 1; this.request = request;
            const result = configPatch.castLoadDeferred?.promise || (configPatch.castLoadFailure ? Promise.reject(new Error("failed")) : Promise.resolve(configPatch.castLoadErrorCode));
            return result.then((value) => {
                if (!this.mediaSession && !configPatch.mediaSessionLate) {
                    this.mediaSession = makeMediaSession(request.media.contentId);
                    this.mediaSession.media.tracks = request.media.tracks;
                    this.mediaSession.activeTrackIds = request.activeTrackIds;
                }
                return value;
            });
        } };
    const castContext = {
        sessionListener: null,
        eventListeners: {},
        castState: configPatch.castInitialState || (configPatch.castNoDevices ? "NO_DEVICES_AVAILABLE" : "NOT_CONNECTED"),
        setOptions(options) { this.options = options; this.setOptionsCalls = (this.setOptionsCalls || 0) + 1; },
        addEventListener(type, listener) {
            this.eventListeners[type] = listener;
            if (type === "session-state") {
                this.sessionListener = (event) => {
                    if (event.sessionState === "SESSION_STARTED" || event.sessionState === "SESSION_RESUMED") this.currentSession = castSession;
                    if (event.sessionState === "SESSION_ENDED") this.currentSession = null;
                    listener(event);
                };
            }
        },
        removeEventListener(type, listener) {
            if (this.eventListeners[type] === listener) delete this.eventListeners[type];
            if (type === "session-state") this.sessionListener = null;
        },
        getCurrentSession() { return this.currentSession || null; },
        getCastState() { return this.castState; },
        emitCastState(castState) { this.castState = castState; if (castState === "NO_DEVICES_AVAILABLE" || castState === "NOT_CONNECTED") this.currentSession = null; this.eventListeners["cast-state"]?.({ castState }); },
        requestSession() {
            this.requestSessionCalls = (this.requestSessionCalls || 0) + 1;
            if (configPatch.castRequestThrows) throw new Error("secret Cast request error");
            return configPatch.castRequestDeferred?.promise || (configPatch.castRequestFailure ? Promise.reject(configPatch.castRequestFailure === true ? "ERROR" : configPatch.castRequestFailure) : Promise.resolve());
        },
    };
    const castApi = {
        context: castContext, session: castSession,
        framework: { CastContext: { getInstance: () => castContext },
            CastContextEventType: { SESSION_STATE_CHANGED: "session-state", CAST_STATE_CHANGED: "cast-state" }, CastState: { NO_DEVICES_AVAILABLE: "NO_DEVICES_AVAILABLE", NOT_CONNECTED: "NOT_CONNECTED", CONNECTING: "CONNECTING", CONNECTED: "CONNECTED" }, SessionEventType: { MEDIA_SESSION: "media-session" },
            SessionState: { SESSION_STARTING: "SESSION_STARTING", SESSION_STARTED: "SESSION_STARTED", SESSION_RESUMING: "SESSION_RESUMING", SESSION_RESUMED: "SESSION_RESUMED", SESSION_ENDING: "SESSION_ENDING", SESSION_ENDED: "SESSION_ENDED" } },
    };
    const chromeApi = { cast: { AutoJoinPolicy: { ORIGIN_SCOPED: "ORIGIN_SCOPED" },
         ErrorCode: { CANCEL: "cancel" },
         media: { DEFAULT_MEDIA_RECEIVER_APP_ID: "CC1AD845", TrackType: { TEXT: "TEXT" }, TextTrackType: { SUBTITLES: "SUBTITLES" }, MediaCommand: { SEEK: "SEEK", PAUSE: "PAUSE" }, PlayerState: { PAUSED: "PAUSED", PLAYING: "PLAYING", BUFFERING: "BUFFERING", IDLE: "IDLE" }, ResumeState: { PLAYBACK_PAUSE: "PLAYBACK_PAUSE", PLAYBACK_START: "PLAYBACK_START" },
            Track: class { constructor(trackId, trackType) { this.trackId = trackId; this.type = trackType; } },
            MediaInfo: class { constructor(contentId, contentType) { this.contentId = contentId; this.contentType = contentType; } },
            LoadRequest: class { constructor(mediaInfo) { this.media = mediaInfo; } },
            SeekRequest: class {},
            EditTracksInfoRequest: class { constructor(activeTrackIds) { this.activeTrackIds = activeTrackIds; } } } } };
    const nextAnchor = configPatch.nextAnchor ? {
        href: new URL(configPatch.nextAnchor, "https://example.test/player/").href,
        click() { nextAnchorClicks.push(this.href); },
    } : null;
    const window = { __mediaViewerPlayerShared: sharedRuntime, ...(configPatch.htmx ? { htmx: {} } : {}), ...(configPatch.documentPictureInPicture ? { documentPictureInPicture: configPatch.documentPictureInPicture } : {}), matchMedia(query) { return { matches: Boolean(configPatch.touchControls && (query === "(hover: none)" || query === "(pointer: coarse)")) }; }, addEventListener(type, fn) { windowListeners[type] = fn; }, removeEventListener(type, fn) { if (windowListeners[type] === fn) delete windowListeners[type]; }, location: { assign(url) { navigations.push(url); } } };
    window.__mockProvideCast = () => { window.cast = castApi; window.chrome = chromeApi; };
    const context = {
        document: {
            cookie: "", visibilityState: "visible",
            baseURI: "https://example.test/player/",
            head: Object.assign(head, { querySelectorAll() { return [stylesheet, inaccessibleStylesheet]; }, append(script) { this.appendChild(script); this.script = script; this.callbackAtAppend = window.__onGCastApiAvailable; if (!configPatch.castApiLate) queueMicrotask(() => { if (!configPatch.castUnavailable) window.__mockProvideCast(); window.__onGCastApiAvailable?.(!configPatch.castUnavailable); }); } }),
            body,
            documentElement,
            getElementById(id) { return id === "retry-video" ? retryButton : elements[id] || null; },
            querySelectorAll(selector) { return selector === ".b2-episode-nav a[href]" && nextAnchor ? [nextAnchor] : []; },
            querySelector() { return null; },
            createElement(tag) { return createNode(tag); },
            createComment(text) { return Object.assign(createNode("#comment"), { nodeType: 8, textContent: text }); },
            addEventListener(type, fn) { documentListeners[type] = fn; },
            removeEventListener(type, fn) { if (documentListeners[type] === fn) delete documentListeners[type]; },
        },
        window,
        fetch: (url, options = {}) => { requests.push({ url, options }); return url === "/media" && !configPatch.testMediaFetch ? Promise.resolve(media(configPatch.testMediaResponse)) : fetcher(url, options, requests.length - 1); },
        URLSearchParams,
        URL,
        MutationObserver: class {
            constructor(callback) { this.callback = callback; }
            observe(target) { target._observer = this.callback; }
            disconnect() {}
        },
        getComputedStyle() { return { backgroundColor: "rgb(0, 0, 0)" }; },
        setTimeout(fn, delay) { const id = nextTimeout++; timeouts.set(id, { fn, at: now + delay }); return id; },
        clearTimeout(id) { timeouts.delete(id); },
        setInterval(fn) { const id = nextInterval++; intervals.set(id, fn); return id; },
        clearInterval(id) { intervals.delete(id); },
    };
    context.document.fullscreenEnabled = configPatch.fullscreenEnabled !== false;
    context.document.fullscreenElement = configPatch.initialFullscreenElement || null;
    context.document.exitFullscreen = () => {
        context.document.exitFullscreenCalls = (context.document.exitFullscreenCalls || 0) + 1;
        if (configPatch.fullscreenExitThrows) throw new Error("fullscreen exit failed");
        const result = configPatch.fullscreenExitDeferred?.promise || Promise.resolve();
        return Promise.resolve(result).then(() => {
            context.document.fullscreenElement = null;
            documentListeners.fullscreenchange?.();
        });
    };
    context.document.dispatchFullscreenChange = () => documentListeners.fullscreenchange?.();
    if (!configPatch.fullscreenUnsupported) {
        card.requestFullscreen = () => {
            card.fullscreenRequestCalls = (card.fullscreenRequestCalls || 0) + 1;
            if (configPatch.fullscreenRequestThrows) throw new Error("fullscreen request failed");
            const result = configPatch.fullscreenRequestDeferred?.promise || Promise.resolve();
            return Promise.resolve(result).then(() => {
                context.document.fullscreenElement = card;
                documentListeners.fullscreenchange?.();
            });
        };
    }
    vm.runInNewContext(source, context);
    return { elements, video, requests, intervals, timeouts, advanceTimeouts, navigations, nextAnchorClicks, documentListeners, windowListeners, context, makeMediaSession, videoListeners: listeners, card, frame, tools, controlRow, timelineLabel, volumeLabel, transportControls, optionControls, bingeControls, main, originalParent, originalNextSibling, originalToolsNextSibling, originalTimelineNextSibling, originalVolumeNextSibling, pipWindow, stylesheet };
}

const ok = (body = {}) => ({ ok: true, json: async () => body });
const media = (body = {}) => ok({ source_url: "https://bucket.example/video.mp4", subtitle_urls: [], ...body });
const requestBody = (request) => Object.fromEntries(new URLSearchParams(request.options.body || ""));

test("mouse inactivity hides controls after three seconds and movement restarts the timer", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    const idle = () => player.card.classList.contains("b2-controls-idle");
    assert.equal(idle(), false);
    player.advanceTimeouts(2999);
    assert.equal(idle(), false);
    player.advanceTimeouts(1);
    assert.equal(idle(), true);
    player.card.dispatch("pointermove", { pointerType: "mouse" });
    assert.equal(idle(), false);
    player.advanceTimeouts(2999);
    assert.equal(idle(), false);
    player.advanceTimeouts(1);
    assert.equal(idle(), true, "stationary hover does not keep controls visible");
    player.card.dispatch("pointermove", { pointerType: "touch" });
    assert.equal(idle(), true, "touch movement does not switch custom controls");
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(player.card.listeners.pointermove, undefined);
    assert.equal(player.card.listeners.pointerdown, undefined);
    assert.match(styles, /\.b2-player-card\.b2-controls-idle \.b2-player-tools/);
    assert.match(styles, /b2-controls-idle[\s\S]*:has\(:focus-visible\)/);
    assert.match(styles, /\.b2-player-card:not\(\.b2-native-mobile-controls\)\.b2-controls-idle:not\(:has\(\.b2-player-tools :focus-visible\)\)[\s\S]*cursor:\s*none/);
    assert.match(styles, /\.b2-player-card:not\(\.b2-native-mobile-controls\)\.b2-controls-idle:not\(:has\(\.b2-player-tools :focus-visible\)\) \.b2-video-frame video\s*\{\s*cursor:\s*none/);
});

test("loading status has a reduced-motion-aware CSS animation", () => {
    assert.match(styles, /\.b2-player-status\[data-loading\s*=\s*"true"\]/);
    assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*no-preference\)/);
    assert.match(styles, /\.b2-loading-letter[\s\S]*?--i/);
    assert.match(styles, /\.b2-player-status\[data-loading\s*=\s*"true"\] \.b2-loading-letter[\s\S]*?animation: loading-hop/);
    assert.doesNotMatch(styles, /loading-progress|\.b2-loading-text::after/);
    assert.doesNotMatch(styles, /loading-scroll|text-indent/);
    assert.match(styles, /\.b2-resume-notice\s*\{\s*animation:\s*resume-notice-fade 20\.5s/);
    assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?resume-notice-dismiss 20s steps\(1, end\)/);
});

test("Document Picture-in-Picture custom controls and stylesheet hooks exist", () => {
    assert.match(styles, /\.b2-pip-document/);
    assert.match(styles, /\.b2-player-card-pip/);
    assert.match(styles, /\.b2-pip-document \.b2-player-tools\s*\{[^}]*border-top:\s*0/);
    assert.match(styles, /\.b2-player-tools:has\(:focus-visible\)/);
    assert.match(styles, /\.b2-pip-document \.b2-pip-timeline\s*\{[^}]*inset:\s*auto \.5rem 3\.25rem/);
    assert.doesNotMatch(styles, /\.b2-player-tools:focus-within/);
    assert.match(template, /id="pip-timeline"\s+type="range"/);
    assert.doesNotMatch(template, /id="pip-mute"[^>]*hidden/);
    assert.match(template, /id="pip-volume"[^>]*type="range"/);
});

test("main player exposes the shared timeline and hover timestamp", () => {
    assert.match(template, /<div class="b2-pip-timeline"[^>]*>/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools\s*\{[^}]*position:\s*absolute;[^}]*opacity:\s*0;[^}]*pointer-events:\s*none/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools\s*\{[^}]*flex-wrap:\s*wrap;[^}]*overflow-x:\s*auto/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools\s*\{[^}]*flex-direction:\s*row/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-transport-controls\s*\{[^}]*display:\s*flex/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-control-row\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-control-group\s*\{[^}]*flex:\s*0 0 auto;[^}]*flex-wrap:\s*nowrap/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-option-controls\s*\{[^}]*margin-inline-start:\s*auto/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-control-text,[\s\S]*?display:\s*none/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-control-group > button\.btn\s*\{[^}]*min-height:\s*2rem;[^}]*font-size:\s*\.8rem/);
    assert.match(styles, /@media\s*\(hover:\s*hover\) and \(pointer:\s*fine\)\s*\{[^}]*\.b2-player-card:hover \.b2-player-tools/);
    assert.match(styles, /\.b2-player-card\.b2-native-mobile-controls \.b2-player-tools\s*\{[^}]*display:\s*none/);
    assert.doesNotMatch(styles, /b2-mobile-controls-visible|b2-touch-controls|b2-mobile-cast-control/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools:has\(:focus-visible\)/);
    assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*body:not\(\.b2-pip-document\) \.b2-player-tools\s*\{[^}]*transition:\s*none/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools \.b2-pip-timeline\s*\{[^}]*order:\s*-1/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-pip-timeline\s*\{[^}]*position:\s*relative/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-tools\s*\{[^}]*max-height:\s*100%;[^}]*overflow:\s*auto/);
    assert.match(styles, /@media\s*\(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]*?\.b2-player-card:not\(\.b2-controls-idle\):hover \.b2-video-frame video::-webkit-media-text-track-container/);
    assert.doesNotMatch(styles, /body:not\(\.b2-pip-document\) \.b2-video-frame\s*\{\s*margin-bottom/);
    assert.match(styles, /body:not\(\.b2-pip-document\) \.b2-player-status\s*\{\s*inset:\s*1rem 0 auto/);
    assert.match(styles, /\.b2-player-card:fullscreen \.b2-player-tools\s*\{[^}]*padding:\s*2\.75rem \.65rem \.65rem/);
    assert.doesNotMatch(template.match(/<div class="b2-pip-timeline"[^>]*>/)[0], /hidden/);
    assert.match(template, /<div class="b2-player-tools">\s*<div class="b2-pip-timeline"/);
    assert.match(template, /<div class="b2-player-control-row">\s*<div class="b2-control-group b2-transport-controls"/);
    assert.match(template, /id="seek-back"[\s\S]*?id="play-pause"[\s\S]*?id="seek-forward"/);
    assert.match(template, /<div class="b2-control-group b2-option-controls"[\s\S]*?id="pip-mute"[\s\S]*?id="cast-video"/);
    assert.match(template, /aria-label="Back 10 Seconds"[\s\S]*?aria-label="Play Video"[\s\S]*?aria-label="Forward 10 Seconds"/);
    assert.match(template, /<\/section>\s*<div class="b2-control-group justify-content-center my-2">[\s\S]*?id="start-over"[\s\S]*?id="binge-toggle"/);
    assert.match(styles, /\.b2-pip-document \.b2-player-tools\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/);
    assert.match(styles, /\.b2-pip-document \.b2-control-group > button\.btn\s*\{[^}]*min-height:\s*2rem;[^}]*font-size:\s*\.8rem/);
});

test("main overlay omits playback-speed control and handlers", () => {
    assert.doesNotMatch(template, /b2-speed-control|playback-speed|Playback speed/);
    assert.doesNotMatch(source, /playback-speed|speedSelect|syncPlaybackRate/);
    assert.doesNotMatch(styles, /\.b2-speed-control/);
});

test("mobile mode uses native controls and keeps video taps native", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        touchControls: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(player.video.controls, true);
    assert.equal(player.card.classList.contains("b2-native-mobile-controls"), true);
    assert.equal(player.elements["picture-in-picture"].hidden, true);
    assert.equal(player.video.disablePictureInPicture, false);
    assert.doesNotMatch(player.video.getAttribute("controlslist") || "", /\bnoremoteplayback\b/);
    player.video.dispatch("click");
    assert.equal(player.video.paused, true, "native video click does not invoke the custom playback handler");
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(player.video.controls, false, "custom SDK Cast gates local native controls");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.video.controls, true, "Cast return restores native controls on mobile");
    player.context.window.MediaViewerPlayer.dispose();
});

test("native mode allows browser controls and hides the custom toolbar", () => {
    assert.match(styles, /\.b2-player-card\.b2-native-mobile-controls \.b2-player-tools\s*\{[^}]*display:\s*none/);
    assert.match(styles, /\.b2-player-card\.b2-native-mobile-controls \.b2-player-status\s*\{[^}]*pointer-events:\s*none/);
    assert.match(styles, /\.b2-player-card\.b2-native-mobile-controls \.b2-video-frame video::-webkit-media-text-track-container\s*\{[^}]*transform:\s*none !important/);
});

test("fine-pointer touch switches to native controls and mouse restores custom controls", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        controlslist: "noremoteplayback nodownload",
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("pointerdown", { pointerType: "touch" });
    player.video.dispatch("click", { pointerType: "touch" });
    assert.equal(player.video.controls, true);
    assert.equal(player.video.getAttribute("controlslist"), "nodownload", "native mode removes only the remote-playback restriction");
    assert.equal(player.video.paused, true, "touch pointer does not start paused video");
    assert.equal(player.card.classList.contains("b2-native-mobile-controls"), true);
    const nativeArrow = { key: "ArrowLeft", target: player.video, prevented: false, preventDefault() { this.prevented = true; } };
    player.documentListeners.keydown(nativeArrow);
    assert.equal(nativeArrow.prevented, false, "native video keeps arrow-key defaults");
    assert.equal(player.video.currentTime, 0);
    const nativeSpace = { key: " ", target: player.video, prevented: false, preventDefault() { this.prevented = true; } };
    player.documentListeners.keydown(nativeSpace);
    assert.equal(nativeSpace.prevented, false, "native video keeps Space defaults");
    player.video.dispatch("click", { sourceCapabilities: { firesTouchEvents: true } });
    assert.equal(player.video.paused, true, "sourceCapabilities touch click stays native");
    player.video.paused = false;
    player.video.dispatch("play");
    player.video.dispatch("touchstart");
    player.video.dispatch("click");
    assert.equal(player.video.paused, false, "touch compatibility click does not pause playing video");
    player.video.dispatch("touchstart");
    player.video.dispatch("touchcancel");
    player.video.dispatch("mousedown");
    player.video.dispatch("click");
    assert.equal(player.video.paused, true, "cancelled touch does not swallow the next plain mouse click");
    player.video.dispatch("pointerdown", { pointerType: "mouse" });
    assert.equal(player.video.controls, false, "mouse input restores custom controls on hybrid devices");
    assert.equal(player.card.classList.contains("b2-native-mobile-controls"), false);
    assert.equal(player.video.getAttribute("controlslist"), "noremoteplayback nodownload");
    player.video.dispatch("click", { pointerType: "mouse" });
    await tick();
    assert.equal(player.video.paused, false, "next genuine mouse click retains desktop playback behavior");
    player.context.window.MediaViewerPlayer.dispose();

    const reinitialized = createPlayer(async () => media(), { testMediaFetch: true });
    reinitialized.video.dispatch("pointerdown", { pointerType: "touch" });
    assert.equal(reinitialized.video.controls, true);
    reinitialized.context.window.MediaViewerPlayer.dispose();
    assert.equal(reinitialized.video.controls, false, "dispose restores owned native-control state");
    assert.equal(reinitialized.card.classList.contains("b2-native-mobile-controls"), false);
    assert.equal(reinitialized.video.getAttribute("controlslist"), "noremoteplayback");
    reinitialized.context.window.MediaViewerPlayer.init();
    assert.equal(reinitialized.video.controls, false, "reinit starts in fine-pointer custom mode");
    reinitialized.context.window.MediaViewerPlayer.dispose();
});

test("touch in Document PiP enters native mode and restoration returns to capability mode", async () => {
    const pipWindow = {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; }, close() {},
    };
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow: () => Promise.resolve(pipWindow) },
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    await player.elements["picture-in-picture"].click();
    player.video.ownerDocument = pipWindow.document;
    player.video.dispatch("pointerdown", { pointerType: "touch" });
    player.video.dispatch("click", { pointerType: "touch" });
    assert.equal(player.video.controls, true);
    assert.equal(player.card.classList.contains("b2-native-mobile-controls"), true);
    assert.equal(player.video.paused, true, "touch tap in PiP does not start playback");
    await player.elements["picture-in-picture"].click();
    player.video.ownerDocument = player.context.document;
    assert.equal(player.video.controls, false, "fine-pointer desktop mode returns to custom controls");
    assert.equal(player.card.classList.contains("b2-native-mobile-controls"), false);
    assert.equal(player.video.paused, true);
    player.context.window.MediaViewerPlayer.dispose();
});

test("main timeline previews clamped local time without seeking", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    const timeline = player.elements["pip-timeline"];
    player.video.currentTime = 12;
    timeline.dispatch("pointermove", { clientX: 300, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "0:50");
    assert.equal(player.video.currentTime, 12);
    timeline.dispatch("pointermove", { clientX: 0, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "0:00");
    timeline.dispatch("pointermove", { clientX: 1000, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "1:40");
    player.video.duration = 3661;
    timeline.dispatch("pointermove", { clientX: 300, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "30:30");
    player.video.duration = 7200;
    timeline.dispatch("pointermove", { clientX: 300, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "1:00:00");
    timeline.dispatch("pointermove", { clientX: 300, pointerType: "touch" });
    assert.equal(player.elements["pip-hover-time"].hidden, true);
    timeline.dispatch("pointermove", { clientX: 300, pointerType: "mouse" });
    timeline.dispatch("pointerleave");
    assert.equal(player.elements["pip-hover-time"].hidden, true);
});

test("main custom controls replace native controls and synchronize local volume", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    assert.equal(player.video.controls, false);
    await tick();
    player.video.dispatch("loadedmetadata");
    const mute = player.elements["pip-mute"];
    const volume = player.elements["pip-volume"];
    assert.equal(mute.hidden, false);
    assert.equal(player.volumeLabel.hidden, false);
    mute.click();
    assert.equal(player.video.muted, true);
    assert.equal(mute.attributes["aria-pressed"], "true");
    mute.click();
    assert.equal(player.video.muted, false);
    volume.value = "0.4";
    volume.dispatch("input");
    assert.equal(player.video.volume, 0.4);
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(mute.disabled, true, "local mute is unavailable while casting");
    assert.equal(volume.disabled, true, "local volume is unavailable while casting");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(mute.disabled, false);
    assert.equal(volume.disabled, false);
    assert.equal(player.video.controls, false);
    player.context.window.MediaViewerPlayer.dispose();
});

test("main video clicks toggle safe local playback after resume is ready", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("click");
    await tick();
    assert.equal(player.video.paused, false);
    player.video.dispatch("click");
    assert.equal(player.video.paused, true);
    assert.equal(player.video.controls, false);
    player.context.window.MediaViewerPlayer.dispose();
});

test("fullscreen uses player card, syncs state, and preserves custom controls", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    const button = player.elements["player-fullscreen"];
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);
    await button.click();
    assert.equal(player.card.fullscreenRequestCalls, 1);
    assert.equal(player.context.document.fullscreenElement, player.card);
    assert.equal(button.attributes["aria-label"], "Exit Fullscreen");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(player.video.controls, false);
    player.context.document.fullscreenElement = null;
    player.context.document.dispatchFullscreenChange();
    assert.equal(button.attributes["aria-label"], "Enter Fullscreen", "Escape or external exit updates label");
    assert.equal(button.attributes["aria-pressed"], "false");
    await button.click();
    player.context.document.fullscreenElement = player.card;
    player.context.document.dispatchFullscreenChange();
    await button.click();
    assert.equal(player.context.document.exitFullscreenCalls, 1);
    assert.equal(player.context.document.fullscreenElement, null);
    assert.equal(player.video.controls, false);
    player.context.window.MediaViewerPlayer.dispose();
});

test("fullscreen rejects unsupported, failed, pending, and PiP requests safely", async () => {
    for (const config of [
        { fullscreenEnabled: false },
        { fullscreenUnsupported: true },
    ]) {
        const unsupported = createPlayer(async () => ok(), config);
        assert.equal(unsupported.elements["player-fullscreen"].hidden, true);
        assert.equal(unsupported.elements["player-fullscreen"].disabled, true);
        unsupported.context.window.MediaViewerPlayer.dispose();
    }
    const throwing = createPlayer(async () => ok(), { fullscreenRequestThrows: true });
    await throwing.elements["player-fullscreen"].click();
    assert.equal(throwing.elements["player-fullscreen"].disabled, false);
    assert.equal(throwing.context.document.fullscreenElement, null);
    const denied = createPlayer(async () => ok(), {
        fullscreenRequestDeferred: { promise: Promise.reject(new Error("denied")) },
    });
    await denied.elements["player-fullscreen"].click();
    assert.equal(denied.elements["player-fullscreen"].disabled, false);
    assert.equal(denied.context.document.fullscreenElement, null);
    denied.context.window.MediaViewerPlayer.dispose();
    const pending = deferred();
    const pipWindow = {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; }, close() {},
    };
    const waiting = createPlayer(async () => ok(), {
        fullscreenRequestDeferred: pending,
        documentPictureInPicture: { requestWindow: () => Promise.resolve(pipWindow) },
    });
    const enter = waiting.elements["player-fullscreen"].click();
    assert.equal(waiting.elements["player-fullscreen"].disabled, true);
    waiting.elements["player-fullscreen"].click();
    assert.equal(waiting.card.fullscreenRequestCalls, 1, "pending request cannot be duplicated");
    pending.resolve();
    await enter;
    await waiting.elements["picture-in-picture"].click();
    assert.equal(waiting.elements["player-fullscreen"].disabled, true);
    assert.equal(waiting.context.document.fullscreenElement, waiting.card);
    waiting.context.window.MediaViewerPlayer.dispose();
    await tick();
    assert.equal(waiting.context.document.fullscreenElement, null);
});

test("fullscreen disposal removes listener and exits only this player's fullscreen", async () => {
    const otherCard = {};
    const unrelated = createPlayer(async () => ok(), { initialFullscreenElement: otherCard });
    unrelated.context.window.MediaViewerPlayer.dispose();
    assert.equal(unrelated.context.document.exitFullscreenCalls || 0, 0);

    const player = createPlayer(async () => ok());
    await player.elements["player-fullscreen"].click();
    player.context.window.MediaViewerPlayer.dispose();
    await tick();
    assert.equal(player.context.document.fullscreenElement, null);
    assert.equal(player.documentListeners.fullscreenchange, undefined);

    const lateRequest = deferred();
    const late = createPlayer(async () => ok(), { fullscreenRequestDeferred: lateRequest });
    const request = late.elements["player-fullscreen"].click();
    late.context.window.MediaViewerPlayer.dispose();
    lateRequest.resolve();
    await request;
    assert.equal(late.context.document.fullscreenElement, null, "late completion cannot leave disposed card fullscreen");
});

test("Chromecast timeline uses matching remote time, seeks remotely, and refreshes cleanly", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, mediaDuration: 7200, estimatedTime: 120, remotePlayerState: "PAUSED", seekPending: true,
    });
    await tick();
    player.video.duration = Number.NaN;
    player.video.dispatch("loadedmetadata");
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const timeline = player.elements["pip-timeline"];
    assert.equal(timeline.disabled, false);
    assert.equal(timeline.max, "7200");
    assert.equal(timeline.value, "120");
    timeline.value = "600";
    timeline.dispatch("input");
    assert.equal(remote.seekCalls[0].currentTime, 600);
    assert.equal(remote.seekCalls[0].resumeState, "PLAYBACK_PAUSE");
    assert.equal(timeline.disabled, true, "pending remote seeks disable the timeline");
    remote.seekSuccess();
    assert.equal(timeline.disabled, false);
    remote.playerState = "PLAYING";
    remote.getEstimatedTime = () => 240;
    remote.updateListener(true);
    const refresh = [...player.intervals.values()].find(Boolean);
    assert.equal(typeof refresh, "function");
    remote.getEstimatedTime = () => 300;
    refresh();
    assert.equal(timeline.value, "300");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.intervals.size, 0);
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(player.intervals.size, 0);
});

test("Chromecast checkpoints receiver progress and resumes it after reopening", async () => {
    const pendingSave = deferred();
    let storedOffset = 12;
    const respond = async (url, options) => {
        if (url === "/progress" && options.method === "GET") return ok({ offset: storedOffset });
        if (url === "/progress" && options.method === "POST") {
            const offset = Number(requestBody({ options }).offset);
            if (offset === 25) await pendingSave.promise;
            storedOffset = offset;
            return ok();
        }
        return media();
    };
    const player = createPlayer(respond, { testMediaFetch: true });
    const saves = () => player.requests.filter(({ url, options }) =>
        url === "/progress" && options.method === "POST",
    );
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    let position = 25;
    remote.getEstimatedTime = () => position;
    const [refresh, save] = player.intervals.values();
    refresh();
    assert.equal(saves().length, 0);
    save();
    await tick();
    assert.equal(player.video.currentTime, 12);
    assert.equal(requestBody(saves()[0]).offset, "25");

    position = 35;
    save();
    position = 40;
    remote.playerState = "PAUSED";
    remote.updateListener(true);
    remote.updateListener(true);
    assert.equal(player.intervals.size, 0);
    position = 45;
    player.windowListeners.pagehide();
    position = 50;
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.video.currentTime, 50);
    player.context.window.MediaViewerPlayer.dispose();

    const returning = createPlayer(respond, { testMediaFetch: true },
        player.context.window.__mediaViewerPlayerShared);
    await tick();
    returning.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(returning.requests.some(({ url }) => url === "/progress"), false);
    pendingSave.resolve();
    await returning.context.window.MediaViewerPlayer.ready;
    await tick();
    assert.deepEqual(saves().map((request) => requestBody(request).offset), ["25", "40", "45", "50"]);
    assert.equal(saves()[2].options.keepalive, true);
    assert.equal(returning.video.currentTime, 50);
});

test("Chromecast saves the latest valid position on player disposal", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, estimatedTime: 42 });
    await tick();
    player.video.dispatch("loadedmetadata");
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    cast.session.getMediaSession().getEstimatedTime = () => NaN;
    player.context.window.MediaViewerPlayer.dispose();
    await player.context.window.MediaViewerPlayer.ready;
    const saves = player.requests.filter(({ url, options }) =>
        url === "/progress" && options.method === "POST",
    );
    assert.deepEqual(saves.map((request) => requestBody(request).offset), ["42"]);
    assert.equal(player.intervals.size, 0);
});

test("Chromecast completion clears progress and disconnect does not recreate it", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, viewed_url: "/viewed" });
    await tick();
    player.video.dispatch("loadedmetadata");
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    player.context.window.chrome.cast.media.IdleReason = { FINISHED: "FINISHED" };
    remote.playerState = "IDLE";
    remote.idleReason = "FINISHED";
    remote.updateListener(false);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    await player.context.window.MediaViewerPlayer.ready;
    const writes = player.requests.filter(({ options }) => options.method !== "GET");
    assert.deepEqual(writes.map(({ url, options }) => [url, options.method]), [
        ["/progress", "DELETE"], ["/viewed", "POST"],
    ]);
});

test("Cast return restores the latest valid position from the matching receiver", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, estimatedTime: 63, remotePlayerState: "PAUSED",
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    player.video.currentTime = 12;
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.video.currentTime, 63, "receiver position replaces unrelated local position");
    assert.equal(player.video.paused, true, "return does not autoplay local playback");
    assert.equal(player.elements["pip-timeline"].value, "63", "local timeline reflects returned position");
    player.context.window.MediaViewerPlayer.dispose();

    const resumed = createPlayer(async () => media(), {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
        estimatedTime: 38,
    });
    await tick();
    resumed.video.dispatch("loadedmetadata");
    resumed.context.window.cast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    const resumedRemote = resumed.context.window.cast.session.getMediaSession();
    resumedRemote.getEstimatedTime = () => 54;
    const remoteUpdate = resumedRemote.updateListener;
    remoteUpdate?.(false);
    resumedRemote.getEstimatedTime = () => Number.NaN;
    remoteUpdate?.(true);
    resumed.context.window.cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(resumed.video.currentTime, 54, "cached valid progress survives invalid teardown time");
    resumedRemote.getEstimatedTime = () => 88;
    remoteUpdate?.(true);
    assert.equal(resumed.video.currentTime, 54, "stale remote callback cannot overwrite local return position");
    resumed.context.window.MediaViewerPlayer.dispose();
});

test("Cast return accepts zero, clamps duration, and rejects unrelated or invalid positions", async () => {
    for (const [estimatedTime, expected] of [[0, 0], [150, 100]]) {
        const player = createPlayer(async () => media(), {
            testMediaFetch: true, estimatedTime, mediaDuration: 100,
        });
        await tick();
        player.video.dispatch("loadedmetadata");
        const cast = player.context.window.cast;
        cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
        await tick();
        cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
        assert.equal(player.video.currentTime, expected);
        player.context.window.MediaViewerPlayer.dispose();
    }

    for (const estimatedTime of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
        const player = createPlayer(async () => media(), { testMediaFetch: true, estimatedTime });
        await tick();
        player.video.dispatch("loadedmetadata");
        player.video.currentTime = 12;
        const cast = player.context.window.cast;
        cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
        await tick();
        cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
        assert.equal(player.video.currentTime, 12, `invalid remote time ${estimatedTime} is rejected`);
        player.context.window.MediaViewerPlayer.dispose();
    }

    const wrongMedia = createPlayer(async () => media(), {
        testMediaFetch: true, currentCastMedia: "https://other.example/media.mp4",
    });
    await tick();
    wrongMedia.video.dispatch("loadedmetadata");
    wrongMedia.video.currentTime = 12;
    wrongMedia.context.window.cast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    wrongMedia.context.window.cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(wrongMedia.video.currentTime, 12, "mismatched media cannot change local position");
    wrongMedia.context.window.MediaViewerPlayer.dispose();

    const failedLoad = createPlayer(async () => media(), {
        testMediaFetch: true, castLoadFailure: true, estimatedTime: 73,
    });
    await tick();
    failedLoad.video.dispatch("loadedmetadata");
    failedLoad.video.currentTime = 12;
    const failedCast = failedLoad.context.window.cast;
    failedCast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    failedCast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(failedLoad.video.currentTime, 12, "failed cast load cannot hand off remote time");
    failedLoad.context.window.MediaViewerPlayer.dispose();
});

test("Cast return waits for metadata and outranks the saved-position request", async () => {
    for (const [estimatedTime, expected] of [[41, 41], [150, 100], [0, 0]]) {
        const player = createPlayer(async () => media(), {
            testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
            estimatedTime,
        });
        await tick();
        player.video.duration = Number.NaN;
        player.video.currentTime = 9;
        const cast = player.context.window.cast;
        cast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
        cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
        player.video.duration = 100;
        player.video.dispatch("loadedmetadata");
        await tick();
        assert.equal(player.video.currentTime, expected);
        assert.equal(player.requests.filter(({ url, options }) => url === "/progress" && options.method === "GET").length, 0);
        player.context.window.MediaViewerPlayer.dispose();
    }
});

test("Cast return overrides an already-pending saved-position GET", async () => {
    const savedPosition = deferred();
    const player = createPlayer((url, options) => {
        if (url === "/media") return Promise.resolve(media());
        if (url === "/progress" && options.method === "GET") return savedPosition.promise;
        return Promise.resolve(ok());
    }, {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    const remote = cast.session.getMediaSession();
    remote.getEstimatedTime = () => 44;
    remote.updateListener?.(true);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    savedPosition.resolve(ok({ offset: 3 }));
    await tick();
    assert.equal(player.video.currentTime, 44);
    assert.equal(player.elements["pip-timeline"].value, "44");
    assert.equal(player.video.paused, true);
    player.context.window.MediaViewerPlayer.dispose();
});

test("Cast return retains valid cache through null media and rejects replacement or failed-load samples", async () => {
    const teardown = createPlayer(async () => media(), {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
        estimatedTime: 29,
    });
    await tick();
    teardown.video.dispatch("loadedmetadata");
    teardown.video.currentTime = 8;
    const teardownCast = teardown.context.window.cast;
    teardownCast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    const teardownRemote = teardownCast.session.getMediaSession();
    teardownRemote.updateListener?.(false);
    teardownCast.session.emitMediaSession(null);
    teardownCast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(teardown.video.currentTime, 29, "null MEDIA_SESSION retains last valid position");
    teardown.context.window.MediaViewerPlayer.dispose();

    const replaced = createPlayer(async () => media(), {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
        estimatedTime: 29,
    });
    await tick();
    replaced.video.dispatch("loadedmetadata");
    replaced.video.currentTime = 8;
    const replacedCast = replaced.context.window.cast;
    replacedCast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    replacedCast.session.getMediaSession().updateListener?.(true);
    replacedCast.session.emitMediaSession(replaced.makeMediaSession("https://other.example/media.mp4"));
    replacedCast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(replaced.video.currentTime, 8, "replacement with different media invalidates old sample");
    replaced.context.window.MediaViewerPlayer.dispose();

    const pendingLoad = deferred();
    const failed = createPlayer(async () => media(), {
        testMediaFetch: true, castLoadDeferred: pendingLoad, estimatedTime: 73,
    });
    await tick();
    failed.video.dispatch("loadedmetadata");
    await tick();
    failed.video.currentTime = 8;
    const failedCast = failed.context.window.cast;
    failedCast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const earlyMedia = failed.makeMediaSession("https://bucket.example/video.mp4");
    failedCast.session.emitMediaSession(earlyMedia);
    earlyMedia.updateListener?.(true);
    pendingLoad.reject(new Error("load failed"));
    await tick();
    failedCast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(failed.video.currentTime, 8, "failed load cannot hand off early receiver sample");
    failed.context.window.MediaViewerPlayer.dispose();
});

test("Chromecast timeline stays unavailable for unsupported or mismatched remote media", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, seekUnsupported: true, mediaDuration: 200, estimatedTime: 20,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(player.elements["pip-timeline"].disabled, true);
    player.elements["pip-timeline"].dispatch("pointermove", { clientX: 300, pointerType: "mouse" });
    assert.equal(player.elements["pip-hover-time"].textContent, "1:40", "preview remains available without remote seek support");
    const session = cast.session;
    session.emitMediaSession(player.makeMediaSession("https://other.example/media.mp4"));
    assert.equal(player.elements["pip-timeline"].disabled, true);
    assert.equal(player.elements["pip-timeline"].value, "0");
    player.context.window.MediaViewerPlayer.dispose();
});

test("Document Picture-in-Picture lifts native captions whenever overlay controls are visible", () => {
    assert.match(styles, /\.b2-pip-document \.b2-player-card-pip:not\(\.b2-controls-idle\):hover video::-webkit-media-text-track-container,\s*\.b2-pip-document \.b2-player-card-pip:has\(\.b2-player-tools :focus-visible\) video::-webkit-media-text-track-container\s*\{[^}]*transform:\s*translateY\(-6\.25rem\)/);
    assert.match(styles, /@media\s*\(hover:\s*none\)\s*\{[^}]*\}[^}]*\.b2-pip-document video::-webkit-media-text-track-container\s*\{[^}]*transform:\s*translateY\(-6\.25rem\)/);
    assert.match(styles, /\.b2-player-card:not\(\.b2-controls-idle\):hover \.b2-video-frame video::-webkit-media-text-track-container/);
    assert.doesNotMatch(styles, /\.b2-player-card:fullscreen \.b2-video-frame video::-webkit-media-text-track-container\s*\{[^}]*transform:/);
    assert.match(styles, /\.b2-player-card:has\(\.b2-player-tools :focus-visible\) \.b2-video-frame video::-webkit-media-text-track-container\s*\{[^}]*transform:\s*translateY\(-8rem\)/);
});

test("Document Picture-in-Picture moves the existing player and restores it on close or pagehide", async () => {
    assert.match(template, /<button\b[^>]*id="picture-in-picture"/);
    const pipWindow = {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; },
        closeCalls: 0, close() { this.closeCalls += 1; },
    };
    let requests = 0;
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow() { requests += 1; return Promise.resolve(pipWindow); } },
    });
    const button = player.elements["picture-in-picture"];
    const timeline = player.elements["pip-timeline"];
    const mute = player.elements["pip-mute"];
    const volume = player.elements["pip-volume"];
    assert.equal(player.video.controls, false, "custom controls replace native controls on the page");
    assert.equal(player.timelineLabel.hidden, false);
    assert.equal(mute.hidden, false);
    assert.equal(player.volumeLabel.hidden, false);
    assert.equal(player.tools.parentNode, player.card);
    assert.equal(player.elements["binge-toggle"].parentNode, player.bingeControls);
    assert.equal(player.elements["start-over"].parentNode, player.bingeControls);
    assert.equal(player.bingeControls.parentNode, player.main);
    assert.equal(player.timelineLabel.parentNode, player.tools);
    assert.equal(player.timelineLabel.nextSibling, player.originalTimelineNextSibling);
    assert.equal(player.volumeLabel.parentNode, player.optionControls);
    assert.equal(player.volumeLabel.nextSibling, player.originalVolumeNextSibling);
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const track = player.video.textTracks[0];
    player.video.currentTime = 37;
    player.video.paused = false;
    const playPause = player.elements["play-pause"];
    const captions = player.elements["cast-captions-toggle"];
    assert.equal(captions.attributes["aria-pressed"], "false");

    await button.click();
    assert.equal(requests, 1);
    assert.equal(button.hidden, false);
    assert.equal(player.card.parentNode, pipWindow.document.body);
    assert.equal(player.elements["binge-toggle"].parentNode, player.bingeControls, "binge toggle stays in the main-page row during PiP");
    assert.equal(player.elements["start-over"].parentNode, player.bingeControls, "Start Over stays in the main-page row during PiP");
    assert.equal(player.video.parentNode, player.frame);
    assert.equal(player.video.textTracks[0], track);
    assert.equal(track.mode, "disabled");
    assert.equal(player.video.currentTime, 37);
    assert.equal(player.video.paused, false);
    assert.equal(player.card.classList.contains("b2-player-card-pip"), true);
    assert.equal(player.video.controls, false);
    assert.equal(player.tools.parentNode, player.frame);
    assert.equal(playPause.parentNode, player.transportControls, "PiP retains the existing play button in moved controls");
    assert.equal(captions.parentNode, player.optionControls, "PiP retains the existing captions button in moved controls");
    assert.equal(timeline.disabled, false);
    timeline.value = "42";
    timeline.dispatch("input");
    assert.equal(player.video.currentTime, 42);
    player.video.currentTime = 140;
    player.video.dispatch("timeupdate");
    assert.equal(timeline.value, "100", "timeline display clamps current time to media duration");
    timeline.value = "-5";
    timeline.dispatch("input");
    assert.equal(player.video.currentTime, 0, "seek range clamps below zero");
    timeline.value = "101";
    timeline.dispatch("input");
    assert.equal(player.video.currentTime, 100, "seek range clamps above duration");
    timeline.value = "not-a-number";
    timeline.dispatch("input");
    assert.equal(player.video.currentTime, 100, "invalid timeline input leaves valid playback time unchanged");
    player.video.duration = Number.NaN;
    player.video.currentTime = Number.NaN;
    player.video.dispatch("durationchange");
    assert.equal(timeline.disabled, true);
    assert.equal(timeline.max, "0");
    assert.equal(timeline.value, "0");
    player.video.duration = 0;
    player.video.currentTime = 12;
    player.video.dispatch("durationchange");
    assert.equal(timeline.disabled, true);
    player.video.duration = 100;
    player.video.currentTime = 12;
    player.video.dispatch("durationchange");
    assert.equal(timeline.disabled, false);

    player.video.paused = true;
    player.video.dispatch("pause");
    assert.equal(playPause.attributes["aria-pressed"], "false");
    assert.equal(playPause.attributes["aria-label"], "Play Video");
    assert.equal(playPause.classes.has("active"), false);
    player.elements["play-pause"].click();
    await tick();
    assert.equal(player.video.paused, false, "existing play control remains active in PiP");
    assert.equal(playPause.attributes["aria-pressed"], "true");
    assert.equal(playPause.classes.has("active"), true);
    player.elements["play-pause"].click();
    assert.equal(player.video.paused, true, "existing pause control remains active in PiP");
    assert.equal(playPause.attributes["aria-pressed"], "false");
    assert.equal(playPause.classes.has("active"), false);
    player.elements["seek-back"].click();
    assert.equal(player.video.currentTime, 2, "existing backward seek remains active in PiP");
    player.elements["seek-forward"].click();
    assert.equal(player.video.currentTime, 12, "existing forward seek remains active in PiP");
    player.elements["cast-captions-toggle"].click();
    assert.equal(track.mode, "showing", "existing captions control updates the original native text track");
    assert.equal(captions.attributes["aria-pressed"], "true");
    assert.equal(captions.classes.has("active"), true);
    player.video.volume = 0.6;
    player.video.dispatch("volumechange");
    assert.equal(volume.value, "0.6", "volume range follows native volumechange events");
    player.video.volume = 0;
    player.video.dispatch("volumechange");
    assert.equal(volume.value, "0");
    assert.equal(mute.textContent, "Unmute");
    mute.click();
    assert.equal(player.video.volume, 0.6, "unmute restores last positive volume after volume reaches zero");
    assert.equal(player.video.muted, false);
    volume.value = "1.4";
    volume.dispatch("input");
    assert.equal(player.video.volume, 1, "volume range clamps above one");
    volume.value = "-0.4";
    volume.dispatch("input");
    assert.equal(player.video.volume, 0, "volume range clamps below zero");
    volume.value = "invalid";
    volume.dispatch("input");
    assert.equal(Number.isFinite(player.video.volume), true, "invalid volume input never sets a nonfinite volume");
    player.video.dispatch("play");
    player.video.dispatch("ended");
    assert.equal(playPause.attributes["aria-pressed"], "false", "ended media is not pressed");

    assert.equal(timeline.hidden, false);
    assert.equal(player.timelineLabel.hidden, false);
    assert.equal(mute.hidden, false);
    assert.equal(player.volumeLabel.hidden, false);
    assert.equal(player.video.controls, false);
    assert.equal(player.tools.parentNode, player.frame);
    assert.equal(player.elements["cast-captions-toggle"].disabled, false);
    assert.equal(pipWindow.document.head.children.some((node) => node.href === "/static/player.css"), true);
    assert.equal(pipWindow.document.head.children.some((node) => node.tagName === "base"), true);

    await button.click();
    assert.equal(pipWindow.closeCalls, 1);
    assert.equal(player.video.controls, false);
    assert.equal(player.tools.parentNode, player.card);
    assert.equal(player.elements["play-pause"], playPause, "restoration keeps the same play button");
    assert.equal(player.elements["cast-captions-toggle"], captions, "restoration keeps the same captions button");
    assert.equal(playPause.parentNode, player.transportControls);
    assert.equal(captions.attributes["aria-pressed"], "true");
    assert.equal(player.timelineLabel.hidden, false);
    assert.equal(player.tools.nextSibling, player.originalToolsNextSibling);
    assert.equal(player.timelineLabel.parentNode, player.tools);
    assert.equal(player.timelineLabel.nextSibling, player.originalTimelineNextSibling);
    assert.equal(player.volumeLabel.parentNode, player.optionControls);
    assert.equal(player.volumeLabel.nextSibling, player.originalVolumeNextSibling);
    assert.equal(mute.hidden, false);
    assert.equal(player.volumeLabel.hidden, false);
    assert.equal(player.card.parentNode, player.originalParent);
    assert.equal(player.card.nextSibling, player.originalNextSibling);
    assert.equal(player.card.classList.contains("b2-player-card-pip"), false);
    assert.equal(player.video.textTracks[0], track);
    assert.equal(track.mode, "showing");

    await button.click();
    pipWindow.listeners.pagehide();
    assert.equal(player.card.parentNode, player.originalParent);
    assert.equal(player.card.nextSibling, player.originalNextSibling);
    assert.equal(player.tools.parentNode, player.card);
    assert.equal(player.tools.nextSibling, player.originalToolsNextSibling);
    assert.equal(player.timelineLabel.parentNode, player.tools);
    assert.equal(player.timelineLabel.nextSibling, player.originalTimelineNextSibling);
    assert.equal(player.volumeLabel.parentNode, player.optionControls);
    assert.equal(player.volumeLabel.nextSibling, player.originalVolumeNextSibling);
    assert.equal(player.video.controls, false);
});

test("left and right arrows seek ten seconds in the main player and Document PiP", async () => {
    const pipWindow = {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), styleSheets: [], createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; },
        closeCalls: 0, close() { this.closeCalls += 1; },
    };
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow: () => Promise.resolve(pipWindow) },
    });
    const keyboardEvent = (key, options = {}) => ({
        key, target: options.target || player.video,
        ...options,
        prevented: false,
        preventDefault() { this.prevented = true; },
    });
    const mainKeydown = (event) => player.documentListeners.keydown?.(event);

    player.video.currentTime = 50;
    const backward = keyboardEvent("ArrowLeft");
    mainKeydown(backward);
    assert.equal(player.video.currentTime, 40);
    assert.equal(backward.prevented, true);
    const forward = keyboardEvent("ArrowRight");
    mainKeydown(forward);
    assert.equal(player.video.currentTime, 50);
    assert.equal(forward.prevented, true);

    player.video.currentTime = 5;
    mainKeydown(keyboardEvent("ArrowLeft"));
    assert.equal(player.video.currentTime, 0, "backward seek is bounded at zero");
    player.video.currentTime = 95;
    mainKeydown(keyboardEvent("ArrowRight"));
    assert.equal(player.video.currentTime, 100, "forward seek is bounded at duration");

    player.video.currentTime = 50;
    await player.elements["picture-in-picture"].click();
    await tick();
    const pipKeydown = (event) => pipWindow.document.listeners.keydown?.(event);
    const originalGetElementById = player.context.document.getElementById;
    player.context.document.getElementById = (id) =>
        id === "seek-back" || id === "seek-forward" ? null : originalGetElementById(id);
    player.elements["seek-back"].disabled = true;
    const unavailablePipSeek = keyboardEvent("ArrowLeft");
    pipKeydown(unavailablePipSeek);
    assert.equal(player.video.currentTime, 50, "disabled PiP seek does not change playback time");
    assert.equal(unavailablePipSeek.prevented, false, "disabled PiP seek preserves native key behavior");
    player.elements["seek-back"].disabled = false;
    const pipBackward = keyboardEvent("ArrowLeft");
    pipKeydown(pipBackward);
    assert.equal(player.video.currentTime, 40, "PiP supports backward seek");
    const pipForward = keyboardEvent("ArrowRight");
    pipKeydown(pipForward);
    assert.equal(player.video.currentTime, 50, "PiP supports forward seek");
    assert.equal(pipBackward.prevented, true);
    assert.equal(pipForward.prevented, true);

    const ignored = [
        keyboardEvent("ArrowLeft", { defaultPrevented: true }),
        keyboardEvent("ArrowLeft", { ctrlKey: true }),
        keyboardEvent("ArrowRight", { target: { tagName: "INPUT" } }),
        keyboardEvent("ArrowRight", { target: { tagName: "TEXTAREA" } }),
        keyboardEvent("ArrowRight", { target: { tagName: "SELECT" } }),
        keyboardEvent("ArrowRight", { target: { isContentEditable: true } }),
        keyboardEvent("x"),
    ];
    for (const event of ignored) {
        const before = player.video.currentTime;
        pipKeydown(event);
        assert.equal(player.video.currentTime, before);
        assert.equal(event.prevented, false);
    }

    pipWindow.listeners.pagehide();
    assert.equal(typeof pipWindow.document.listeners.keydown, "undefined", "PiP listener is removed on restoration");
    player.context.document.getElementById = originalGetElementById;
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(typeof player.documentListeners.keydown, "undefined", "main listener is removed on disposal");
});

test("spacebar toggles playback in the main player and Document PiP without overriding focused controls", async () => {
    const pipWindow = {
        document: Object.assign(createNode("document"), { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } }),
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; },
        close() {},
    };
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow: async () => pipWindow },
    });
    const unavailable = spacebarEvent(player.video);
    player.documentListeners.keydown(unavailable);
    assert.equal(player.video.playCalls || 0, 0, "spacebar waits for playback readiness");
    assert.equal(unavailable.prevented, false);
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();

    for (const inPip of [false, true]) {
        if (inPip) await player.elements["picture-in-picture"].click();
        const keydown = inPip ? pipWindow.document.listeners.keydown : player.documentListeners.keydown;
        const target = inPip ? player.video : player.context.document.body;
        const play = spacebarEvent(target);
        keydown(play);
        await tick();
        assert.equal(player.video.paused, false, "spacebar starts playback");
        assert.equal(play.prevented, true, "spacebar prevents native toggling and page scrolling");
        const repeat = spacebarEvent(target, { repeat: true });
        keydown(repeat);
        await tick();
        assert.equal(player.video.paused, false, "holding spacebar does not repeatedly toggle");
        assert.equal(repeat.prevented, true, "holding spacebar does not scroll the page");
        const pause = spacebarEvent(target);
        keydown(pause);
        assert.equal(player.video.paused, true, "spacebar pauses playback");
        assert.equal(pause.prevented, true);

        const ignored = [
            { defaultPrevented: true }, { altKey: true }, { ctrlKey: true },
            { metaKey: true }, { shiftKey: true }, { key: "Enter" },
            ...["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"].map(tagName => ({
                target: { tagName: "SPAN", parentElement: { tagName } },
            })),
            { target: { isContentEditable: true } },
            { target: { tagName: "SPAN", parentElement: { isContentEditable: true } } },
        ];
        for (const options of ignored) {
            const event = spacebarEvent(target, options);
            keydown(event);
            await tick();
            assert.equal(player.video.paused, true, "typing and native focused controls retain spacebar behavior");
            assert.equal(event.prevented, false);
        }
    }
    pipWindow.listeners.pagehide();
    assert.equal(pipWindow.document.listeners.keydown, undefined);
    player.documentListeners.keydown(spacebarEvent(player.context.document.body));
    await tick();
    assert.equal(player.video.paused, false, "main-page shortcut survives PiP restoration");
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(player.documentListeners.keydown, undefined);
});

test("spacebar toggles a focused video with native controls disabled", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    for (const paused of [false, true]) {
        player.video.paused = paused;
        const event = spacebarEvent(player.video);
        player.documentListeners.keydown(event);
        await tick();
        assert.equal(player.video.paused, !paused, "custom shortcut toggles focused video playback");
        assert.equal(event.prevented, true);
    }
    assert.equal(player.video.playCalls || 0, 1);
});

test("spacebar routes playback to Chromecast and respects pending commands", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, remotePausePending: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const keydown = player.documentListeners.keydown;
    const pause = spacebarEvent(player.video);
    keydown(pause);
    assert.deepEqual(remote.pauseCalls, [null]);
    assert.equal(pause.prevented, true);
    keydown(spacebarEvent(player.video));
    assert.equal(remote.pauseCalls.length, 1, "pending pause cannot be duplicated");
    remote.pauseSuccess();
    remote.playerState = "PAUSED";
    remote.updateListener(true);
    keydown(spacebarEvent(player.video));
    assert.deepEqual(remote.playCalls, [null]);
    assert.equal(player.video.playCalls || 0, 0, "Chromecast spacebar never starts the local video");
    assert.equal(player.video.paused, true);
});

test("video clicks toggle Chromecast playback without starting local playback", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, remotePausePending: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    player.video.dispatch("click");
    assert.deepEqual(remote.pauseCalls, [null]);
    assert.equal(player.video.playCalls || 0, 0);
    player.video.dispatch("click");
    assert.equal(remote.pauseCalls.length, 1, "pending commands cannot be duplicated");
    remote.pauseSuccess();
    remote.playerState = "PAUSED";
    remote.updateListener(true);
    player.video.dispatch("click");
    assert.deepEqual(remote.playCalls, [null]);
    assert.equal(player.video.playCalls || 0, 0);
    remote.playerState = "IDLE";
    remote.updateListener(true);
    player.video.dispatch("click");
    assert.equal(remote.playCalls.length, 1, "unsupported remote states remain unchanged");
    assert.equal(player.video.playCalls || 0, 0);
});

test("Document Picture-in-Picture is hidden without API and tolerates rejection and rapid clicks", async () => {
    const unsupported = createPlayer(async () => ok());
    assert.equal(unsupported.elements["picture-in-picture"].hidden, true);
    const incomplete = createPlayer(async () => ok(), { documentPictureInPicture: {} });
    assert.equal(incomplete.elements["picture-in-picture"].hidden, true);

    const pending = deferred();
    let calls = 0;
    const rejected = createPlayer(async () => ok(), {
        documentPictureInPicture: { requestWindow() { calls += 1; return pending.promise; } },
    });
    const button = rejected.elements["picture-in-picture"];
    const first = button.click();
    button.click();
    assert.equal(calls, 1, "duplicate clicks do not open concurrent PiP windows");
    pending.reject(new Error("PiP unavailable"));
    await first;
    await tick();
    assert.equal(rejected.card.parentNode, rejected.originalParent);
    assert.match(rejected.elements["player-status"].textContent, /Could not open picture-in-picture/);

    const partialWindow = {
        document: { documentElement: createNode("html"), body: Object.assign(createNode("body"), { append() { throw new Error("partial PiP setup"); } }), head: createNode("head"), createElement(tag) { return createNode(tag); } },
        addEventListener() {}, closeCalls: 0, close() { this.closeCalls += 1; },
    };
    const partial = createPlayer(async () => ok(), {
        documentPictureInPicture: { requestWindow: () => Promise.resolve(partialWindow) },
    });
    await partial.elements["picture-in-picture"].click();
    assert.equal(partialWindow.closeCalls, 1);
    assert.equal(partial.card.parentNode, partial.originalParent);
    assert.equal(partial.card.nextSibling, partial.originalNextSibling);
    assert.equal(partial.video.controls, false);
    assert.equal(partial.tools.parentNode, partial.card);
    assert.equal(partial.timelineLabel.parentNode, partial.tools);
    assert.equal(partial.timelineLabel.hidden, false);
    assert.equal(partial.volumeLabel.hidden, false);
    assert.equal(partial.elements["pip-mute"].hidden, false);
});

test("Document Picture-in-Picture restores and closes on main pagehide or disposal, including late resolution", async () => {
    for (const ending of ["pagehide", "dispose"]) {
        const pipWindow = {
            document: { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } },
            listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; }, closeCalls: 0,
            close() { this.closeCalls += 1; },
        };
        const player = createPlayer(async () => ok(), {
            documentPictureInPicture: { requestWindow: () => Promise.resolve(pipWindow) },
        });
        await player.elements["picture-in-picture"].click();
        if (ending === "pagehide") player.windowListeners.pagehide();
        else player.context.window.MediaViewerPlayer.dispose();
        assert.equal(pipWindow.closeCalls, 1);
        assert.equal(player.card.parentNode, player.originalParent);
        assert.equal(player.card.nextSibling, player.originalNextSibling);
        assert.equal(player.tools.parentNode, player.card);
        assert.equal(player.tools.nextSibling, player.originalToolsNextSibling);
        assert.equal(player.timelineLabel.parentNode, player.tools);
        assert.equal(player.timelineLabel.nextSibling, player.originalTimelineNextSibling);
        assert.equal(player.volumeLabel.parentNode, player.optionControls);
        assert.equal(player.volumeLabel.nextSibling, player.originalVolumeNextSibling);
        assert.equal(player.video.controls, false);
        assert.equal(player.timelineLabel.hidden, false);
        assert.equal(player.volumeLabel.hidden, false);
        assert.equal(player.elements["pip-mute"].hidden, false);
        if (ending === "dispose") {
            assert.equal(player.videoListeners.get("volumechange")?.length || 0, 0);
            assert.equal(player.elements["pip-timeline"].listeners.input, undefined);
            assert.equal(player.elements["pip-volume"].listeners.input, undefined);
        }
    }

    const late = deferred();
    const lateWindow = { closeCalls: 0, close() { this.closeCalls += 1; } };
    const pendingPlayer = createPlayer(async () => ok(), {
        documentPictureInPicture: { requestWindow: () => late.promise },
    });
    const opening = pendingPlayer.elements["picture-in-picture"].click();
    pendingPlayer.context.window.MediaViewerPlayer.dispose();
    late.resolve(lateWindow);
    await opening;
    assert.equal(lateWindow.closeCalls, 1);
    assert.equal(pendingPlayer.card.parentNode, pendingPlayer.originalParent);
});

test("Document Picture-in-Picture local controls do not change hidden playback during Cast", async () => {
    const pipWindow = {
        document: { documentElement: createNode("html"), body: createNode("body"), head: createNode("head"), createElement(tag) { return createNode(tag); } },
        listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; }, close() {},
    };
    const player = createPlayer(async () => media(), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow: () => Promise.resolve(pipWindow) },
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    await player.elements["picture-in-picture"].click();

    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const localTime = player.video.currentTime = 17;
    const localVolume = player.video.volume = 0.65;
    const localMuted = player.video.muted = false;
    const timeline = player.elements["pip-timeline"];
    assert.equal(timeline.disabled, false, "timeline remains available for supported receiver seeking");
    assert.equal(player.elements["pip-mute"].disabled, true);
    assert.equal(player.elements["pip-volume"].disabled, true);
    timeline.value = "48";
    timeline.dispatch("input");
    const remote = cast.session.getMediaSession();
    assert.equal(remote.seekCalls[0].currentTime, 48, "timeline seeks the receiver");
    player.elements["pip-mute"].click();
    player.elements["pip-volume"].value = "0.2";
    player.elements["pip-volume"].dispatch("input");
    assert.equal(player.video.currentTime, localTime, "PiP timeline cannot seek the local video while casting");
    assert.equal(player.video.volume, localVolume, "PiP volume cannot change local audio while casting");
    assert.equal(player.video.muted, localMuted, "PiP mute cannot change local audio while casting");
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(player.intervals.size, 0, "PiP disposal clears remote progress refresh");
});

test("playback button sits between seek controls and keeps its state icon", async () => {
    const controls = template.match(/<div class="b2-player-tools">([\s\S]*?)<\/section>/)[1];
    assert.match(controls, /class="b2-control-group b2-transport-controls"\s+role="group"\s+aria-label="Playback controls"/);
    assert.match(controls, /class="b2-control-group b2-option-controls"\s+role="group"\s+aria-label="Playback options"/);
    assert.ok(controls.indexOf('id="seek-back"') < controls.indexOf('id="play-pause"'));
    assert.ok(controls.indexOf('id="play-pause"') < controls.indexOf('id="seek-forward"'));
    assert.doesNotMatch(controls, /id="start-over"/);
    const markup = controls.match(/<button\b[^>]*id="play-pause"[^>]*>([\s\S]*?)<\/button>/)[0];
    assert.match(markup, /class="b2-control-label"><i class="bi-play-fill" aria-hidden="true"><\/i>\s*<span class="b2-control-text">Play<\/span><\/span>/);
    assert.match(markup, /class="b2-control-size" aria-hidden="true"><i class="bi-play-fill"><\/i>\s*Play<\/span>/);
    assert.match(markup, /class="b2-control-size" aria-hidden="true"><i class="bi-pause-fill"><\/i>\s*Pause<\/span>/);
    assert.match(styles, /\.b2-control-group > button\.btn\s*\{[^}]*display:\s*inline-grid[^}]*flex:\s*0 0 max-content[^}]*width:\s*max-content/);
    assert.match(styles, /\.b2-control-label,\s*\.b2-control-size\s*\{[^}]*grid-area:\s*control-label/);
    assert.match(controls, /b2-control-size" aria-hidden="true">Captions: Off/);
    assert.match(controls, /b2-control-size" aria-hidden="true">Captions: On/);
    assert.match(template, /b2-control-size" aria-hidden="true">Binge Mode: On/);
    assert.match(template, /b2-control-size" aria-hidden="true">Binge Mode: Off/);

    const player = createPlayer(async () => media(), { testMediaFetch: true });
    const button = player.elements["play-pause"];
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(button.textContent, "Play");
    assert.equal(button.iconClass, "bi-play-fill");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.iconAriaHidden, true);
    button.click();
    await tick();
    assert.equal(button.textContent, "Pause");
    assert.equal(button.iconClass, "bi-pause-fill");
    assert.equal(button.attributes["aria-label"], "Pause Video");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    player.video.dispatch("pause");
    assert.equal(button.textContent, "Play");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
    assert.equal(button.iconClass, "bi-play-fill");
});

test("below-video controls row always contains Start Over and conditionally contains Binge Mode", () => {
    const playerCard = template.match(/<section class="b2-player-card"[\s\S]*?<\/section>/)[0];
    assert.doesNotMatch(playerCard, /id="binge-toggle"/);
    assert.doesNotMatch(playerCard, /id="start-over"/);
    const belowVideoRow = template.match(/<\/section>\s*<div class="b2-control-group justify-content-center my-2">([\s\S]*?)<\/div>\s*<nav class="b2-episode-nav"/);
    assert.ok(belowVideoRow, "controls row follows player card and precedes episode navigation");
    assert.match(belowVideoRow[1], /<button class="btn btn-outline-secondary" id="start-over" type="button"><span class="b2-control-label"><i class="bi-arrow-counterclockwise"><\/i> Start Over<\/span><\/button>/);
    assert.match(belowVideoRow[1], /\{% if next_url %\}\s*<button class="btn \{% if player_config\.binge_mode %\}btn-success\{% else %\}btn-danger\{% endif %\}"/);
    assert.match(belowVideoRow[1], /id="binge-toggle"/);
    const startOverMarkup = belowVideoRow[1].slice(0, belowVideoRow[1].indexOf("</button>") + "</button>".length);
    assert.doesNotMatch(startOverMarkup, /\{% if next_url %\}/);
    assert.match(belowVideoRow[1], /<\/button>\s*\{% endif %\}/);
});

test("local play button waits for resume readiness and follows native playback events", async () => {
    const pendingMedia = deferred();
    const player = createPlayer((url) => url === "/media" ? pendingMedia.promise : Promise.resolve(ok()), { testMediaFetch: true });
    const button = player.elements["play-pause"];
    assert.equal(button.textContent, "Play");
    assert.equal(button.attributes["aria-label"], "Play Video");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
    assert.equal(button.disabled, true);
    button.click();
    assert.equal(player.video.playCalls || 0, 0);
    pendingMedia.resolve(media());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(button.disabled, false);
    button.click();
    button.click();
    assert.equal(player.video.playCalls, 1);
    await tick();
    assert.equal(button.textContent, "Pause");
    assert.equal(button.attributes["aria-label"], "Pause Video");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    assert.equal(button.iconClass, "bi-pause-fill");
    assert.equal(button.iconAriaHidden, true);
    player.video.dispatch("pause");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
    assert.equal(button.textContent, "Play");
    assert.equal(button.iconClass, "bi-play-fill");
    player.video.currentTime = player.video.duration;
    player.video.dispatch("ended");
    assert.equal(button.textContent, "Play");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
    button.click();
    await tick();
    assert.equal(button.textContent, "Pause");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    assert.equal(button.iconClass, "bi-pause-fill");
    assert.equal(player.video.currentTime, 0);
});

test("local play rejection and throw show safe feedback and recover on playback", async () => {
    for (const config of [{ localPlayFailure: true }, { localPlayThrows: true }]) {
        const player = createPlayer(async () => media(), { testMediaFetch: true, ...config });
        await tick();
        player.video.dispatch("loadedmetadata");
        await tick();
        player.elements["play-pause"].click();
        await tick();
        assert.match(player.elements["player-status"].textContent, /Could not play video/);
        assert.doesNotMatch(player.elements["player-status"].textContent, /secret/);
        assert.equal(player.elements["play-pause"].textContent, "Play");
        player.video.play = () => {
            queueMicrotask(() => player.video.dispatch("play"));
            return Promise.resolve();
        };
        player.elements["play-pause"].click();
        await tick();
        assert.equal(player.elements["play-pause"].textContent, "Pause");
        assert.notEqual(player.elements["player-status"].textContent, "Could not play video");
    }
});

test("Cast play pause follows matching receiver state without touching local playback", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, remotePlayerState: "PLAYING" });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const button = player.elements["play-pause"];
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "Pause");
    assert.equal(button.iconClass, "bi-pause-fill");
    assert.equal(button.iconAriaHidden, true);
    assert.equal(button.attributes["aria-label"], "Pause Video");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    button.click();
    assert.deepEqual(remote.pauseCalls, [null]);
    assert.equal(button.textContent, "Pause", "success callback does not optimistically claim receiver state");
    remote.playerState = "PAUSED";
    remote.updateListener(true);
    assert.equal(button.textContent, "Play");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
    assert.equal(button.iconClass, "bi-play-fill");
    button.click();
    assert.deepEqual(remote.playCalls, [null]);
    remote.playerState = "BUFFERING";
    remote.updateListener(true);
    assert.equal(button.textContent, "Pause");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    assert.equal(button.iconClass, "bi-pause-fill");
    assert.equal(player.video.playCalls || 0, 0);
    assert.equal(cast.session.loadCalls, 1);
});

test("Cast play pause is unavailable for unsupported pause, unknown state, or wrong media", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, pauseUnsupported: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const button = player.elements["play-pause"];
    assert.equal(button.disabled, true);
    remote.playerState = "PAUSED";
    remote.updateListener(true);
    assert.equal(button.disabled, false, "play does not require a nonexistent PLAY command");
    remote.playerState = "IDLE";
    remote.updateListener(true);
    assert.equal(button.disabled, true);
    cast.session.emitMediaSession(player.makeMediaSession("https://other.example/video.mp4"));
    assert.equal(button.disabled, true);
});

test("Cast play pause protects pending requests and ignores stale callbacks after end or disposal", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, remotePausePending: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const button = player.elements["play-pause"];
    button.click();
    button.click();
    assert.equal(remote.pauseCalls.length, 1);
    assert.equal(button.disabled, true);
    remote.pauseFailureCallback();
    assert.match(player.elements["player-status"].textContent, /Could not pause on Chromecast/);
    assert.equal(button.disabled, false);
    remote.pause = (_request, success) => success();
    button.click();
    assert.equal(player.elements["player-status"].textContent, "Playing on Chromecast");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    remote.pauseSuccess?.();
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "Play");
    assert.equal(player.video.playCalls || 0, 0);
    assert.equal(cast.session.loadCalls, 1);

    const disposed = createPlayer(async () => media(), { testMediaFetch: true, remotePausePending: true });
    await tick();
    disposed.video.dispatch("loadedmetadata");
    await tick();
    const disposedCast = disposed.context.window.cast;
    disposedCast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const disposedMedia = disposedCast.session.getMediaSession();
    disposed.elements["play-pause"].click();
    disposed.context.window.MediaViewerPlayer.dispose();
    disposedMedia.pauseSuccess?.();
    assert.equal(disposed.elements["play-pause"].disabled, true);
});

test("casting indication persists while active; end and load failure still fade", async () => {
    const fresh = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    fresh.video.dispatch("loadedmetadata");
    await tick();
    fresh.context.window.cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(fresh.elements["player-status"].textContent, "Playing on Chromecast");
    fresh.advanceTimeouts(15500);
    assert.equal(fresh.elements["player-status"].textContent, "Playing on Chromecast");

    const resumed = createPlayer(async () => media(), {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
    });
    await tick();
    resumed.video.dispatch("loadedmetadata");
    await tick();
    resumed.context.window.cast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    resumed.advanceTimeouts(15500);
    assert.equal(resumed.elements["player-status"].textContent, "Playing on Chromecast");

    fresh.context.window.cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(fresh.elements["player-status"].textContent, "Casting ended. Press play to continue here.");
    fresh.advanceTimeouts(15500);
    assert.equal(fresh.elements["player-status"].textContent, "");

    const failed = createPlayer(async () => media(), {
        testMediaFetch: true, castLoadFailure: true,
    });
    await tick();
    failed.video.dispatch("loadedmetadata");
    await tick();
    failed.context.window.cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.match(failed.elements["player-status"].textContent, /Could not start casting/);
    failed.advanceTimeouts(15500);
    assert.equal(failed.elements["player-status"].textContent, "");
});

test("Cast play failure and throw restore controls with safe feedback", async () => {
    for (const config of [{ remotePlayFailure: true }, { remotePlayThrow: true }]) {
        const player = createPlayer(async () => media(), {
            testMediaFetch: true, remotePlayerState: "PAUSED", ...config,
        });
        await tick();
        player.video.dispatch("loadedmetadata");
        await tick();
        const cast = player.context.window.cast;
        cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
        await tick();
        player.elements["play-pause"].click();
        assert.match(player.elements["player-status"].textContent, /Could not play on Chromecast/);
        assert.doesNotMatch(player.elements["player-status"].textContent, /secret/);
        assert.equal(player.elements["play-pause"].disabled, false);
    }
});

test("Cast play pause callbacks from replaced media cannot alter current controls", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, remotePausePending: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const oldMedia = cast.session.getMediaSession();
    player.elements["play-pause"].click();
    const staleFailure = oldMedia.pauseFailureCallback;
    const replacement = player.makeMediaSession("https://bucket.example/video.mp4");
    replacement.playerState = "PAUSED";
    cast.session.emitMediaSession(replacement);
    staleFailure();
    assert.equal(player.elements["play-pause"].textContent, "Play");
    assert.equal(player.elements["play-pause"].disabled, false);
    assert.notEqual(player.elements["player-status"].textContent, "Could not pause on Chromecast");
    assert.equal(cast.session.loadCalls, 1);
    assert.equal(player.video.playCalls || 0, 0);
});

test("player button labels use title case in markup and after state changes", async () => {
    for (const label of [
        "Back to Details", "10 Sec", "Start Over", "Pop Out", "Cast",
        "Binge Mode:", "Previous Episode", "Next Episode",
        "Back 10 Seconds", "Forward 10 Seconds", "Play Video", "Mute Video",
        "Turn Captions On", "Enter Picture-in-Picture", "Choose Playback Device",
    ]) assert(template.includes(label), `template includes title-cased label: ${label}`);

    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true,
        documentPictureInPicture: { requestWindow: async () => player.pipWindow },
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const captions = player.elements["cast-captions-toggle"];
    assert.equal(captions.attributes["aria-label"], "Turn Captions On");
    captions.click();
    assert.equal(captions.attributes["aria-label"], "Turn Captions Off");
    assert.equal(captions.attributes.title, "Turn Captions Off");

    const pip = player.elements["picture-in-picture"];
    await pip.click();
    assert.equal(pip.textContent, "Return to Page");
    assert.equal(pip.attributes["aria-label"], "Return Player to Page");
    assert.equal(pip.attributes.title, "Return Player to Page");
    const mute = player.elements["pip-mute"];
    assert.equal(mute.attributes["aria-label"], "Mute Video");
    mute.click();
    assert.equal(mute.attributes["aria-label"], "Unmute Video");
    assert.equal(mute.attributes.title, "Unmute Video");
    await pip.click();
    assert.equal(pip.textContent, "Pop Out");
    assert.equal(pip.attributes["aria-label"], "Enter Picture-in-Picture");
    assert.equal(pip.attributes.title, "Enter Picture-in-Picture");
});

test("shared wireless control shows its icon and cast label", () => {
    const button = template.match(/<button\b[^>]*id="cast-video"[^>]*>([\s\S]*?)<\/button>/);
    assert(button);
    assert.match(button[0], /type="button"/);
    assert.match(button[0], /aria-label="Choose Playback Device"/);
    assert.match(button[0], /title="Choose Playback Device"/);
    assert.match(button[0], /\sdisabled(?:\s|>)/);
    assert.doesNotMatch(button[0], /\shidden(?:\s|>)/);
    assert.match(button[1], /class="b2-control-label">\s*<span class="b2-control-text">Cast<\/span>\s*<svg\s+class="b2-chromecast-icon"\s+viewBox="0 0 24 24"\s+aria-hidden="true"\s+focusable="false">/);
    assert.match(button[1], /<path d="M3 14a9 9 0 0 1 9 9M3 19a4 4 0 0 1 4 4"/);
    assert.doesNotMatch(button[1], /b2-control-size|Connect|Cast Video|AirPlay/);
    assert.match(button[1], /<span class="b2-control-text">Cast<\/span>/);
    assert.doesNotMatch(styles, /#cast-video\s*\{[^}]*(?:width:|flex:)/);
    assert.match(styles, /#cast-video \.b2-control-label\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*gap:/);
    assert.match(styles, /\.b2-airplay-icon,\s*\.b2-chromecast-icon\s*\{[^}]*width:\s*1\.25rem[^}]*height:\s*1\.25rem/);
    assert.doesNotMatch(template, /google-cast-launcher|id="airplay-video"/);
});

test("custom player omits native controls while wireless playback remains available", () => {
    const video = template.match(/<video\b[^>]*id="b2-video"[^>]*>/);
    assert(video);
    assert.doesNotMatch(video[0], /\scontrols(?:\s|>)/);
    assert.match(video[0], /\scontrolslist="[^"]*\bnoremoteplayback\b[^"]*"/);
    assert.doesNotMatch(video[0], /\sdisableRemotePlayback(?:\s|=|>)/);
    assert.doesNotMatch(template, /playback-speed|Playback speed/);
    assert.match(template, /id="player-fullscreen"[^>]*aria-label="Enter Fullscreen"/);
});

test("Captions toggle is accessible, always visible, and initially unavailable", () => {
    const button = template.match(/<button\b[^>]*id="cast-captions-toggle"[^>]*>([\s\S]*?)<\/button>/);
    assert(button);
    assert.match(button[0], /type="button"/);
    assert.match(button[0], /aria-pressed="false"/);
    assert.doesNotMatch(button[0], /\shidden(?:\s|>)/);
    assert.match(button[0], /\sdisabled(?:\s|>)/);
    assert.match(button[1], /class="b2-control-label">Captions: Off<\/span>/);
    assert.match(button[1], /class="b2-control-size" aria-hidden="true">Captions: Off<\/span>/);
    assert.match(button[1], /class="b2-control-size" aria-hidden="true">Captions: On<\/span>/);
});

test("saved-position notice is isolated for timed dismissal and replacement", async () => {
    const player = createPlayer(async (url, options) => url === "/progress" && options.method === "GET" ? ok({ offset: 30 }) : ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const status = player.elements["player-status"];
    assert.equal(status.textContent, "Position loaded");
    assert.match(status._html, /class="b2-resume-notice"/);

    player.video.dispatch("error");
    assert.doesNotMatch(status._html, /b2-resume-notice/);
    player.context.document.getElementById("retry-video").click();
    assert.equal(status.textContent, "Retrying…");
    assert.doesNotMatch(status._html, /b2-resume-notice/);
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(status.textContent, "Position loaded");
    assert.match(status._html, /class="b2-resume-notice"/);
});

test("failed saved-position lookup does not create a fading notice", async () => {
    const player = createPlayer(async (url, options) => url === "/progress" && options.method === "GET" ? Promise.reject(new Error("offline")) : ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const status = player.elements["player-status"];
    assert.equal(status.textContent, "Position could not be loaded");
    assert.doesNotMatch(status._html, /b2-resume-notice/);
});

test("failed playback-position save shows a fading notice", async () => {
    const player = createPlayer(async (_url, options) => options.method === "POST" ? { ok: false } : ok({ offset: null }));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 10;
    player.video.dispatch("play");
    player.video.dispatch("playing");
    [...player.intervals.values()][0]();
    await tick();
    const status = player.elements["player-status"];
    assert.equal(status.textContent, "Could not save playback position");
    assert.match(status._html, /class="b2-resume-notice"/);
});

test("loading animation follows media fetch, metadata, failure, and retry lifecycle", async () => {
    const pending = deferred();
    let mediaCalls = 0;
    const player = createPlayer((url) => {
        if (url !== "/media") return Promise.resolve(ok());
        mediaCalls += 1;
        return mediaCalls === 1 ? pending.promise : Promise.resolve(media());
    }, { testMediaFetch: true });
    const status = player.elements["player-status"];
    assert.equal(status.attributes["data-loading"], "true");
    await tick();
    assert.equal(status.attributes["data-loading"], "true");
    const loadingMarkup = status._html;
    const visualLetters = [...loadingMarkup.matchAll(/class="b2-loading-letter"[^>]*>(.*?)<\/span>/g)].map((match) => match[1]).join("");
    assert.equal(visualLetters, "Loading video…");
    assert.match(loadingMarkup, /aria-hidden="true"/);
    assert.match(loadingMarkup, /class="visually-hidden">Loading video…<\/span>/);
    pending.resolve(media());
    await tick();
    player.video.dispatch("loadedmetadata");
    assert.equal(status.attributes["data-loading"], undefined);

    player.video.dispatch("error");
    assert.equal(status.attributes["data-loading"], undefined);
    player.context.document.getElementById("retry-video").click();
    assert.equal(status.attributes["data-loading"], "true");
    await tick();
    player.video.dispatch("loadedmetadata");
    assert.equal(status.attributes["data-loading"], undefined);
});

test("media fetch failure stops loading animation", async () => {
    const player = createPlayer((url) => url === "/media" ? Promise.resolve({ ok: false }) : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    assert.equal(player.elements["player-status"].attributes["data-loading"], undefined);
});

test("binge button color follows initial state and each toggle", () => {
    for (const initial of [true, false]) {
        const player = createPlayer(async () => ok(), { binge_mode: initial });
        const button = player.elements["binge-toggle"];
        const assertState = (enabled) => {
            assert.equal(button.classes.has("btn-success"), enabled);
            assert.equal(button.classes.has("btn-danger"), !enabled);
            assert.equal(button.textContent, `Binge Mode: ${enabled ? "On" : "Off"}`);
            assert.equal(button.attributes["aria-pressed"], String(enabled));
        };
        assertState(initial);
        button.click();
        assertState(!initial);
        button.click();
        assertState(initial);
    }
});

test("zero offset is ready; completion at 95% does not navigate; ended obeys binge toggle", async () => {
    const player = createPlayer(async (url, options) => url === "/progress" && options.method === "GET" ? ok({ offset: 0 }) : ok());
    await tick();
    player.video.readyState = 1;
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(player.video.currentTime, 0);
    assert.match(player.elements["player-status"].textContent, /Ready to play/);
    assert.match(player.elements["player-status"]._html, /class="b2-resume-notice"/);
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    await tick();
    assert.deepEqual(player.navigations, []);
    player.elements["binge-toggle"].click();
    player.video.dispatch("ended");
    await tick();
    assert.deepEqual(player.navigations, []);
    player.elements["binge-toggle"].click();
    player.video.dispatch("ended");
    await tick();
    assert.deepEqual(player.navigations, ["/next"]);
});

test("pause and play at 96% continues without recreating progress", async () => {
    const player = createPlayer(async () => ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    await tick();
    player.video.currentTime = 96;
    player.video.dispatch("pause");
    player.video.dispatch("play");
    await tick();
    assert.equal(player.video.paused, false);
    assert.equal(player.requests.filter((request) => request.url === "/progress" && request.options.method === "POST").length, 0);
});

test("native replay from the beginning resets completion and starts one save timer", async () => {
    const player = createPlayer(async () => ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    await tick();
    player.video.dispatch("ended");
    await tick();
    player.video.currentTime = 0;
    player.video.dispatch("play");
    player.video.dispatch("playing");
    assert.equal(player.video.paused, false);
    assert.equal(player.intervals.size, 1);
    [...player.intervals.values()][0]();
    await tick();
    assert.equal(player.intervals.size, 1);
    assert.equal(player.requests.filter((request) => request.url === "/progress" && request.options.method === "POST").length, 1);
});

test("Start Over invalidates an unresolved initial GET and leaves position at zero", async () => {
    const get = deferred();
    const player = createPlayer((url, options) => options.method === "GET" ? get.promise : Promise.resolve(ok()));
    await tick();
    player.video.dispatch("loadedmetadata");
    const restart = player.elements["start-over"].click();
    await tick();
    get.resolve(ok({ offset: 80 }));
    await tick();
    await restart;
    assert.equal(player.video.currentTime, 0);
    assert.doesNotMatch(player.elements["player-status"].textContent, /Resume position ready/);
    assert.doesNotMatch(player.elements["player-status"]._html, /b2-resume-notice/);
});

test("pending old save is skipped at restart; threshold and subsequent play save normally", async () => {
    const post = deferred();
    let held = false;
    const player = createPlayer((url, options) => {
        if (options.method === "GET") return Promise.resolve(ok({ offset: 0 }));
        if (options.method === "POST" && !held) { held = true; return post.promise; }
        return Promise.resolve(ok());
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 94.9;
    player.video.dispatch("play");
    player.video.dispatch("playing");
    [...player.intervals.values()][0]();
    const restart = player.elements["start-over"].click();
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    post.resolve(ok());
    await restart;
    await tick();
    assert.equal(player.requests.filter((r) => r.url === "/viewed").length, 0);
    assert.equal(player.requests.filter((r) => r.options.method === "POST").length, 0);
    assert.equal(player.video.currentTime, 0);
    player.video.dispatch("play");
    player.video.dispatch("playing");
    assert.equal(player.intervals.size, 1);
    player.video.pause();
    player.video.dispatch("play");
    player.video.dispatch("playing");
    assert.equal(player.intervals.size, 1, "native replay does not duplicate timer");
    [...player.intervals.values()][0]();
    await tick();
    assert(player.requests.some((r) => r.options.method === "POST" && requestBody(r).offset === "0"));
});

test("old completion is invalidated by restart and cannot mark viewed or overwrite status", async () => {
    const deletion = deferred();
    const player = createPlayer((url, options) => options.method === "DELETE" ? deletion.promise : Promise.resolve(ok()));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    await tick();
    const restart = player.elements["start-over"].click();
    deletion.resolve(ok());
    await restart;
    await tick();
    assert.equal(player.requests.filter((r) => r.url === "/viewed").length, 0);
    assert.match(player.elements["player-status"].textContent, /Starting from the beginning/);
});

test("tracking failures are handled; ended navigation is consistent and no rejection escapes", async () => {
    const unhandled = [];
    const listener = (error) => unhandled.push(error);
    process.on("unhandledRejection", listener);
    const player = createPlayer(async (url, options) => ({
        ok: !(options.method === "DELETE" || url === "/viewed"), json: async () => ({ offset: null }),
    }));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 95;
    player.video.dispatch("timeupdate");
    player.video.dispatch("timeupdate");
    await tick();
    player.video.dispatch("ended");
    await tick();
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", listener);
    assert.deepEqual(unhandled, []);
    assert.deepEqual(player.navigations, ["/next"]);
    assert.match(player.elements["player-status"].textContent, /could not be updated/);
});

test("retry before and after metadata reloads with selected position; stale GET is ignored", async () => {
    const firstGet = deferred();
    const player = createPlayer((url, options) => options.method === "GET" ? firstGet.promise : Promise.resolve(ok()));
    await tick();
    player.video.dispatch("loadedmetadata");
    player.video.dispatch("error");
    player.context.document.getElementById("retry-video").click();
    player.video.readyState = 0;
    player.video.currentTime = 0;
    player.video.dispatch("loadedmetadata");
    await tick();
    firstGet.resolve(ok({ offset: 80 }));
    await tick();
    assert.notEqual(player.video.currentTime, 80);

    player.video.dispatch("error");
    player.video.currentTime = 23;
    player.video.dispatch("error");
    player.context.document.getElementById("retry-video").click();
    assert.equal(player.video.currentTime, 23);
    assert.equal(player.elements["player-status"].textContent, "Retrying…");
    const retryMarkup = player.elements["player-status"]._html;
    assert.match(retryMarkup, /class="b2-loading-letter"/);
    assert.match(retryMarkup, /class="visually-hidden">Retrying…<\/span>/);
});

test("pausing saves one checkpoint and stops background progress saves", async () => {
    const pending = deferred();
    const player = createPlayer(async (_url, options) =>
        options.method === "POST" ? pending.promise : ok({ offset: null }),
    );
    const saves = () => player.requests.filter(({ url, options }) =>
        url === "/progress" && options.method === "POST",
    );
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.context.document.visibilityState = "hidden";
    player.documentListeners.visibilitychange();
    player.video.dispatch("play");
    assert.equal(player.intervals.size, 0);
    player.video.dispatch("playing");
    const [save] = player.intervals.values();
    player.video.currentTime = 15;
    save();
    await tick();
    assert.equal(saves().length, 1);

    player.video.currentTime = 30;
    save();
    player.windowListeners.pagehide();
    player.video.dispatch("waiting");
    assert.equal(player.intervals.size, 0);
    player.documentListeners.visibilitychange();
    player.video.currentTime = 31;
    player.video.pause();
    assert.equal(player.intervals.size, 0);
    player.video.currentTime = 40;
    player.video.dispatch("pause");
    player.documentListeners.visibilitychange();
    player.windowListeners.pagehide();
    pending.resolve(ok());
    await tick();
    assert.deepEqual(saves().map((request) => requestBody(request).offset), ["15", "31"]);

    await player.video.play();
    assert.equal(player.intervals.size, 1);
    [...player.intervals.values()][0]();
    await tick();
    assert.deepEqual(saves().map((request) => requestBody(request).offset), ["15", "31", "40"]);
});

test("page exit serializes a keepalive save behind pending writes", async () => {
    const pending = deferred();
    const player = createPlayer((url, options) => options.method === "GET" ? Promise.resolve(ok({ offset: null })) : options.method === "POST" ? pending.promise : Promise.resolve(ok()));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 31;
    player.video.dispatch("play");
    player.video.dispatch("playing");
    [...player.intervals.values()][0]();
    await tick();
    player.windowListeners.pagehide();
    assert.equal(player.requests.filter((r) => r.options.method === "POST").length, 1);
    pending.resolve(ok());
    await tick();
    const exitSave = player.requests.filter((r) => r.options.method === "POST")[1];
    assert(exitSave);
    assert.equal(exitSave.options.keepalive, true);
});

test("Start Over re-enables Play after clearing the saved position", async () => {
    const deletion = deferred();
    const player = createPlayer(async (_url, options) => options.method === "DELETE" ? deletion.promise : ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    await player.elements["play-pause"].click();
    player.video.currentTime = 40;
    const restart = player.elements["start-over"].click();
    assert.equal(player.elements["play-pause"].disabled, true);
    assert.equal(player.video.paused, true);
    deletion.resolve(ok());
    await restart;
    assert.equal(player.video.currentTime, 0);
    assert.equal(player.elements["play-pause"].disabled, false);
    assert.equal(player.elements["play-pause"].textContent, "Play");
    await player.elements["play-pause"].click();
    assert.equal(player.video.paused, false);
    assert.equal(player.intervals.size, 1);
});

test("failed Start Over clear remains visible and playback can continue", async () => {
    const player = createPlayer(async (_url, options) => options.method === "DELETE" ? { ok: false } : ok());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const restart = player.elements["start-over"].click();
    await restart;
    assert.match(player.elements["player-status"].textContent, /Could not clear/);
    assert.equal(player.video.currentTime, 0);
    assert.equal(player.elements["play-pause"].disabled, false);
    await player.elements["play-pause"].click();
    assert.equal(player.video.paused, false);
    assert.equal(player.intervals.size, 1);
});

test("media URL fetch defers source attachment and load until success", async () => {
    const pending = deferred();
    const player = createPlayer((url) => url === "/media" ? pending.promise : Promise.resolve(ok()), { testMediaFetch: true });
    assert.equal(player.video.children.length, 0);
    assert.equal(player.video.loadCalls, 0);
    assert.match(player.elements["player-status"].textContent, /Loading video/);
    pending.resolve(media());
    await tick();
    assert.equal(player.video.children.filter((child) => child.tagName === "source").length, 1);
    assert.equal(player.video.loadCalls, 1);
});

test("initial media load starts immediately without scheduling a timeout", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    assert.equal(player.elements["player-status"].attributes["data-loading"], "true");
    await tick();
    assert.equal(player.requests.filter((request) => request.url === "/media").length, 1);
    assert.equal(player.video.children.filter((child) => child.tagName === "source").length, 1);
    assert.equal(player.video.loadCalls, 1);
});

test("Cast availability drives the shared button and requestSession runs from click", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    const button = player.elements["cast-video"];
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
    await tick();
    const { context: castContext } = player.context.window.cast;
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "Cast");
    assert.equal(button.iconClass, "b2-chromecast-icon");
    assert.match(button.querySelector(".b2-control-label").innerHTML, /^<span class="b2-control-text">Cast<\/span>\s*<svg/);
    assert.equal(button.attributes["aria-label"], "Cast Video");
    assert.equal(button.attributes.title, "Cast Video");
    assert.equal(typeof castContext.eventListeners["session-state"], "function");
    assert.equal(typeof castContext.eventListeners["cast-state"], "function");
    button.click();
    assert.equal(castContext.requestSessionCalls, 1);
    assert.equal(button.disabled, true, "request pending disables duplicate requests");
    await tick();
    castContext.emitCastState("CONNECTED");
    assert.equal(button.textContent, "Cast");
    assert.equal(button.attributes["aria-label"], "Chromecast Connected");
    assert.equal(button.classes.has("active"), true);
    assert.equal(button.disabled, false);
    button.click();
    assert.equal(castContext.requestSessionCalls, 2, "connected Cast can reopen its native picker");
    await tick();
    castContext.emitCastState("NOT_CONNECTED");
    assert.equal(button.attributes["aria-label"], "Cast Video");
    assert.equal(button.classes.has("active"), false);
});

test("AirPlay-only shared control works before availability is reported and follows wireless state", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, airplaySupported: true, castUnavailable: true,
    });
    const button = player.elements["cast-video"];
    assert.equal(button.disabled, false, "picker is allowed before availability is reported");
    await tick();
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "Cast");
    assert.equal(button.iconClass, "b2-airplay-icon");
    assert.match(button.querySelector(".b2-control-label").innerHTML, /^<span class="b2-control-text">Cast<\/span>\s*<svg/);
    assert.equal(button.iconAriaHidden, true);
    assert.equal(button.attributes["aria-label"], "AirPlay Video");
    assert.equal(button.attributes.title, "AirPlay Video");
    button.click();
    assert.equal(player.video.pickerCalls, 1, "picker is invoked synchronously on the gesture");
    player.video.dispatch("webkitplaybacktargetavailabilitychanged", { availability: "not-available" });
    assert.equal(button.disabled, true);
    player.video.webkitCurrentPlaybackTargetIsWireless = true;
    player.video.dispatch("webkitcurrentplaybacktargetiswirelesschanged");
    assert.equal(button.textContent, "Cast");
    assert.equal(button.iconClass, "b2-airplay-icon");
    assert.equal(button.attributes["aria-label"], "AirPlay Connected");
    assert.equal(button.classes.has("active"), true);
    assert.equal(button.disabled, false);
    button.click();
    assert.equal(player.video.pickerCalls, 2);
    player.video.webkitCurrentPlaybackTargetIsWireless = false;
    player.video.dispatch("webkitcurrentplaybacktargetiswirelesschanged");
    assert.equal(button.classes.has("active"), false);
    assert.equal(button.disabled, true);
});

test("AirPlay selection leaves playback, seek, and captions local", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true, airplaySupported: true, castUnavailable: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.elements["cast-video"].click();
    assert.equal(player.video.pickerCalls, 1);
    player.video.webkitCurrentPlaybackTargetIsWireless = true;
    player.video.dispatch("webkitcurrentplaybacktargetiswirelesschanged");
    player.video.currentTime = 10;
    player.elements["seek-forward"].click();
    assert.equal(player.video.currentTime, 20);
    player.elements["play-pause"].click();
    await tick();
    assert.equal(player.video.playCalls, 1);
    assert.equal(player.context.window.cast, undefined);
    assert.equal(player.video.controls, false);
});

test("shared wireless button honors active routes then Cast and AirPlay availability", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, airplaySupported: true,
    });
    await tick();
    const button = player.elements["cast-video"];
    const { context: castContext } = player.context.window.cast;
    assert.equal(button.attributes["aria-label"], "Cast Video");
    assert.equal(button.iconClass, "b2-chromecast-icon");
    player.video.webkitCurrentPlaybackTargetIsWireless = true;
    player.video.dispatch("webkitcurrentplaybacktargetiswirelesschanged");
    assert.equal(button.attributes["aria-label"], "AirPlay Connected");
    assert.equal(button.iconClass, "b2-airplay-icon");
    assert.equal(button.classes.has("active"), true);
    castContext.emitCastState("CONNECTED");
    assert.equal(button.attributes["aria-label"], "Chromecast Connected");
    assert.equal(button.iconClass, "b2-chromecast-icon");
    assert.equal(button.classes.has("active"), true);
    castContext.emitCastState("NO_DEVICES_AVAILABLE");
    assert.equal(button.attributes["aria-label"], "AirPlay Connected");
    assert.equal(button.iconClass, "b2-airplay-icon");
    player.video.webkitCurrentPlaybackTargetIsWireless = false;
    player.video.dispatch("webkitcurrentplaybacktargetiswirelesschanged");
    player.video.dispatch("webkitplaybacktargetavailabilitychanged", { availability: "available" });
    assert.equal(button.attributes["aria-label"], "AirPlay Video", "explicit AirPlay availability is used when Cast is unavailable");
});

test("shared wireless button is disabled when neither Cast nor AirPlay is available", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, castNoDevices: true,
    });
    await tick();
    const button = player.elements["cast-video"];
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
    button.click();
    assert.equal(player.context.window.cast.context.requestSessionCalls || 0, 0);
});

test("Cast CONNECTING disables the shared control despite a current session or AirPlay fallback", async () => {
    const connected = createPlayer(async () => media(), {
        testMediaFetch: true, castInitialState: "CONNECTING",
    });
    await tick();
    const connectedButton = connected.elements["cast-video"];
    connected.context.window.cast.context.currentSession = connected.context.window.cast.session;
    assert.equal(connectedButton.disabled, true);
    connectedButton.click();
    assert.equal(connected.context.window.cast.context.requestSessionCalls || 0, 0);

    const airplay = createPlayer(async () => media(), {
        testMediaFetch: true, castInitialState: "CONNECTING", airplaySupported: true,
    });
    await tick();
    const airplayButton = airplay.elements["cast-video"];
    assert.equal(airplayButton.disabled, true);
    airplayButton.click();
    assert.equal(airplay.video.pickerCalls, 0);
});

test("Cast request cancellation is quiet; errors, duplicate clicks, and stale rejection are safe", async () => {
    const pending = deferred();
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, castRequestDeferred: pending,
    });
    await tick();
    const button = player.elements["cast-video"];
    const cast = player.context.window.cast.context;
    button.click();
    button.click();
    assert.equal(cast.requestSessionCalls, 1);
    assert.equal(button.disabled, true);
    cast.emitCastState("CONNECTING");
    assert.equal(button.disabled, true);
    pending.reject(player.context.window.chrome.cast.ErrorCode.CANCEL);
    await tick();
    assert.doesNotMatch(player.elements["player-status"].textContent, /Could not connect/);

    cast.emitCastState("NOT_CONNECTED");
    player.context.window.chrome.cast.ErrorCode.CANCEL = "other-cancel";
    const next = deferred();
    cast.requestSession = () => {
        cast.requestSessionCalls += 1;
        return next.promise;
    };
    button.click();
    next.reject({ code: "failure-secret" });
    await tick();
    assert.match(player.elements["player-status"].textContent, /Could not connect to Chromecast/);
    assert.doesNotMatch(player.elements["player-status"].textContent, /failure-secret/);

    player.context.window.chrome.cast.ErrorCode.CANCEL = "cancel-property";
    const propertyCancel = deferred();
    cast.requestSession = () => propertyCancel.promise;
    button.click();
    propertyCancel.reject({ code: "cancel-property" });
    await tick();
    assert.equal(player.elements["player-status"].textContent, "Could not connect to Chromecast");

    const stale = deferred();
    cast.requestSession = () => stale.promise;
    button.click();
    player.context.window.MediaViewerPlayer.dispose();
    stale.reject("failure-secret");
    await tick();
    assert.doesNotMatch(player.elements["player-status"].textContent, /failure-secret/);
});

test("Cast requestSession synchronous throws are safe and reinit cleans stale callbacks", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, castRequestThrows: true,
    });
    await tick();
    player.elements["cast-video"].click();
    assert.match(player.elements["player-status"].textContent, /Could not connect to Chromecast/);
    assert.doesNotMatch(player.elements["player-status"].textContent, /secret/);

    const stale = deferred();
    const castContext = player.context.window.cast.context;
    castContext.requestSession = () => stale.promise;
    player.elements["cast-video"].click();
    player.context.window.MediaViewerPlayer.dispose();
    assert.equal(castContext.eventListeners["cast-state"], undefined);
    assert.equal(castContext.eventListeners["session-state"], undefined);
    assert.equal(player.videoListeners.get("webkitplaybacktargetavailabilitychanged")?.length || 0, 0);
    player.context.window.MediaViewerPlayer.init();
    await tick();
    assert.equal(typeof castContext.eventListeners["cast-state"], "function");
    assert.equal(player.elements["cast-video"].disabled, false);
    stale.reject("stale-error");
    await tick();
    assert.doesNotMatch(player.elements["player-status"].textContent, /stale-error/);
});

test("wireless picker retries clear only their matching error feedback", async () => {
    const cast = createPlayer(async () => media(), {
        testMediaFetch: true, castRequestFailure: { code: "failure" },
    });
    await tick();
    cast.elements["cast-video"].click();
    await tick();
    assert.equal(cast.elements["player-status"].textContent, "Could not connect to Chromecast");
    cast.context.window.cast.context.requestSession = () => Promise.resolve();
    cast.elements["cast-video"].click();
    await tick();
    assert.equal(cast.elements["player-status"].textContent, "");

    const airplay = createPlayer(async () => media(), {
        testMediaFetch: true, castUnavailable: true, airplaySupported: true, airplayPickerThrows: true,
    });
    await tick();
    airplay.elements["cast-video"].click();
    assert.equal(airplay.elements["player-status"].textContent, "Could not open AirPlay picker");
    airplay.video.webkitShowPlaybackTargetPicker = () => { airplay.video.pickerRetrySucceeded = true; };
    airplay.elements["cast-video"].click();
    assert.equal(airplay.elements["player-status"].textContent, "");
});

test("Cast SDK initializes receiver and enables the shared control before playback", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    const script = player.context.document.head.script;
    assert.equal(typeof player.context.document.head.callbackAtAppend, "function");
    assert.equal(script.src, "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1");
    assert.equal(player.elements["cast-video"].hidden, false);
    assert.equal(player.elements["cast-video"].disabled, true);
    await tick();
    const cast = player.context.window.cast;
    assert.equal(cast.context.setOptionsCalls, 1);
    assert.equal(cast.context.options.receiverApplicationId, "CC1AD845");
    assert.equal(player.elements["cast-video"].disabled, false);
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 24;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(cast.session.request.media.contentId, "https://bucket.example/video.mp4");
    assert.equal(cast.session.request.currentTime, 24);
    assert.equal(player.video.paused, true);
    assert.equal(player.video.controls, false);
    assert.equal(player.video.playCalls || 0, 0);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.video.controls, false);
});

test("Cast load includes signed subtitle tracks and activates first track when captions are enabled", async () => {
    const urls = ["https://bucket.example/en.vtt?signature=one", "https://bucket.example/en-alt.vtt?signature=two"];
    const player = createPlayer(async () => media({ subtitle_urls: urls }), { testMediaFetch: true, captions_enabled: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const { media: castMedia, activeTrackIds } = cast.session.request;
    assert.deepEqual(castMedia.tracks.map((track) => ({
        trackId: track.trackId, type: track.type, trackContentId: track.trackContentId,
        trackContentType: track.trackContentType, subtype: track.subtype, language: track.language, name: track.name,
    })), [
        { trackId: 1, type: "TEXT", trackContentId: urls[0], trackContentType: "text/vtt", subtype: "SUBTITLES", language: "en", name: "English" },
        { trackId: 2, type: "TEXT", trackContentId: urls[1], trackContentType: "text/vtt", subtype: "SUBTITLES", language: "en", name: "English 2" },
    ]);
    assert.deepEqual(Array.from(activeTrackIds), [1]);
});

test("Cast includes selectable subtitle tracks but activates none when captions are disabled", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), { testMediaFetch: true, captions_enabled: false });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(cast.session.request.media.tracks.length, 1);
    assert.deepEqual(Array.from(cast.session.request.activeTrackIds), []);
});

test("Cast safely loads without subtitle tracks", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, captions_enabled: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.deepEqual(Array.from(cast.session.request.media.tracks), []);
    assert.deepEqual(Array.from(cast.session.request.activeTrackIds), []);
});

test("Cast honors local caption preference toggled before casting", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), { testMediaFetch: true, captions_enabled: false });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.textTracks.tracks[0].mode = "showing";
    dispatchTrackChange(player);
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.deepEqual(Array.from(cast.session.request.activeTrackIds), [1]);
});

test("Cast resume reuses matching media and ignores other media and intermediate states", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4" });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const { session, context: castContext } = player.context.window.cast;
    castContext.sessionListener({ sessionState: "SESSION_RESUMING" });
    assert.equal(player.elements["player-status"].textContent, "Ready to play");
    castContext.sessionListener({ sessionState: "SESSION_RESUMED" });
    assert.equal(session.loadCalls, 0);
    assert.equal(player.video.controls, false);
    castContext.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.elements["player-status"].textContent, "Casting ended. Press play to continue here.");

    const other = createPlayer(async () => media(), { testMediaFetch: true, currentCastMedia: "https://other.example/movie.mp4" });
    await tick();
    const otherCast = other.context.window.cast;
    otherCast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    assert.equal(otherCast.session.loadCalls, 0);
    assert.equal(other.video.controls, false);
});

test("Cast waits for saved resume position before loading and ignores stale callbacks after disconnect", async () => {
    const progress = deferred();
    const load = deferred();
    const player = createPlayer((url, options) => url === "/media" ? Promise.resolve(media()) : url === "/progress" && options.method === "GET" ? progress.promise : Promise.resolve(ok()), {
        testMediaFetch: true, castLoadDeferred: load,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(cast.session.loadCalls, 0);
    progress.resolve(ok({ offset: 30 }));
    await tick();
    assert.equal(cast.session.loadCalls, 1);
    assert.equal(cast.session.request.currentTime, 30);
    assert.equal(player.elements["player-status"].textContent, "Connecting to Chromecast");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    load.resolve();
    await tick();
    assert.equal(player.video.controls, false);
    assert.equal(player.elements["player-status"].textContent, "Casting ended. Press play to continue here.");
});

test("Cast loads from zero when saved-position lookup fails", async () => {
    const player = createPlayer((url, options) => url === "/media" ? Promise.resolve(media()) : url === "/progress" && options.method === "GET" ? Promise.reject(new Error("offline")) : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(cast.session.loadCalls, 1);
    assert.equal(cast.session.request.currentTime, 0);
});

test("Cast active state gates local playback and tools; duplicate session events do not reload", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(cast.session.loadCalls, 1);
    assert.equal(player.elements["seek-back"].disabled, false);
    player.video.dispatch("play");
    assert.equal(player.video.paused, true);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(player.elements["seek-back"].disabled, false);
});

test("Cast seek buttons command matching receiver media and preserve local seek behavior", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, estimatedTime: 95 });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    remote.playerState = "PAUSED";
    player.elements["seek-forward"].click();
    assert.equal(remote.seekCalls[0].currentTime, 100);
    assert.equal(remote.seekCalls[0].resumeState, player.context.window.chrome.cast.media.ResumeState.PLAYBACK_PAUSE);
    player.elements["seek-back"].click();
    assert.equal(remote.seekCalls[1].currentTime, 85);
    remote.playerState = "PLAYING";
    player.elements["seek-back"].click();
    assert.equal(remote.seekCalls[2].resumeState, player.context.window.chrome.cast.media.ResumeState.PLAYBACK_START);
    assert.equal(player.video.currentTime, 0);
    assert.equal(cast.session.loadCalls, 1);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    player.video.currentTime = 20;
    player.elements["seek-back"].click();
    assert.equal(player.video.currentTime, 10);
});

test("Cast seek handles unknown duration and ignores nonfinite receiver time", async () => {
    const player = createPlayer(async () => media(), {
        testMediaFetch: true, mediaDuration: Infinity, estimatedTime: 0,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    const keyboardEvent = { key: "ArrowRight", target: player.video, preventDefault() { this.prevented = true; } };
    player.documentListeners.keydown(keyboardEvent);
    assert.equal(remote.seekCalls[0].currentTime, 10, "keyboard seek uses the receiver seek helper");
    assert.equal(keyboardEvent.prevented, true);
    player.elements["seek-back"].click();
    player.elements["seek-forward"].click();
    assert.deepEqual(remote.seekCalls.map((request) => request.currentTime), [10, 0, 10]);
    remote.getEstimatedTime = () => Infinity;
    player.elements["seek-forward"].click();
    assert.equal(remote.seekCalls.length, 3);
});

test("Cast seek stays unavailable without ready matching media or receiver seek support", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, seekUnsupported: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(player.elements["seek-back"].disabled, true);
    await tick();
    assert.equal(player.elements["seek-back"].disabled, true);
    player.elements["seek-back"].click();
    assert.equal(cast.session.getMediaSession().seekCalls, undefined);
    const unavailableShortcut = { key: "ArrowLeft", target: player.video, preventDefault() { this.prevented = true; } };
    player.documentListeners.keydown(unavailableShortcut);
    assert.equal(cast.session.getMediaSession().seekCalls, undefined, "unavailable receiver seek is ignored");
    assert.equal(unavailableShortcut.prevented, undefined, "unavailable seek does not suppress native behavior");
});

test("Cast attaches receiver media after late source load and after media-alive transitions", async () => {
    const pending = deferred();
    const player = createPlayer((url) => url === "/media" ? pending.promise : Promise.resolve(ok()), {
        testMediaFetch: true, mediaSessionLate: true,
    });
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(typeof cast.session.eventListeners["media-session"], "function");
    pending.resolve(media({ subtitle_urls: ["https://bucket.example/en.vtt"] }));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(cast.session.loadCalls, 1);
    assert.equal(player.elements["seek-back"].disabled, true);
    const firstMedia = player.makeMediaSession("https://bucket.example/video.mp4");
    firstMedia.media.tracks = cast.session.request.media.tracks;
    cast.session.emitMediaSession(firstMedia);
    assert.equal(player.elements["seek-back"].disabled, false);
    assert.equal(player.elements["cast-captions-toggle"].hidden, false);

    firstMedia.updateListener(false);
    assert.equal(player.elements["seek-back"].disabled, true);
    const replacement = player.makeMediaSession("https://bucket.example/video.mp4");
    replacement.media.tracks = cast.session.request.media.tracks;
    cast.session.emitMediaSession(replacement);
    assert.equal(player.elements["seek-back"].disabled, false);
    assert.equal(player.elements["cast-captions-toggle"].hidden, false);
});

test("Cast caption toggle selects subtitle tracks, preserves non-text tracks, and persists success", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, captions_url: "/captions", captions_enabled: false,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const button = player.elements["cast-captions-toggle"];
    const remote = cast.session.getMediaSession();
    assert.equal(remote.media.tracks[0].type, "TEXT");
    assert.equal(button.hidden, false);
    remote.media.tracks.push({ trackId: 9, type: "AUDIO" });
    remote.activeTrackIds = [9];
    button.click();
    assert.deepEqual(Array.from(remote.editCalls[0].activeTrackIds), [9, 1]);
    assert.equal(button.getAttribute?.("aria-pressed") || button.attributes["aria-pressed"], "true");
    assert.equal(button.classes.has("active"), true);
    await tick();
    assert.equal(player.requests.some((request) => request.url === "/captions" && requestBody(request).captions_enabled === "true"), true);
    button.click();
    assert.deepEqual(Array.from(remote.editCalls[1].activeTrackIds), [9]);
    await tick();
    assert.equal(button.textContent, "Captions: Off");
    assert.equal(button.attributes["aria-pressed"], "false");
    assert.equal(button.classes.has("active"), false);
});

test("Cast caption toggle stays visible without text tracks and reports failed commands", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, captions_url: "/captions", captionFailure: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const button = player.elements["cast-captions-toggle"];
    button.click();
    assert.match(player.elements["player-status"].textContent, /Could not change Chromecast captions/);
    await tick();
    assert.equal(player.requests.some((request) => request.url === "/captions"), false);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    const noTracks = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    noTracks.video.dispatch("loadedmetadata");
    await tick();
    noTracks.context.window.cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(noTracks.elements["cast-captions-toggle"].hidden, false);
    assert.equal(noTracks.elements["cast-captions-toggle"].disabled, true);
    assert.equal(noTracks.elements["cast-captions-toggle"].attributes["aria-pressed"], "false");
    assert.equal(noTracks.elements["cast-captions-toggle"].classes.has("active"), false);
});

test("Cast command failure feedback is safe and clears after successful retries", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, seekFailure: true, captionFailure: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const remote = cast.session.getMediaSession();
    player.elements["seek-back"].click();
    assert.equal(player.elements["player-status"].textContent, "Could not seek on Chromecast");
    player.advanceTimeouts(15500);
    assert.equal(player.elements["player-status"].textContent, "Playing on Chromecast");
    player.elements["seek-back"].click();
    assert.equal(player.elements["player-status"].textContent, "Could not seek on Chromecast");
    remote.seek = (_request, success) => success();
    player.elements["seek-back"].click();
    assert.equal(player.elements["player-status"].textContent, "Playing on Chromecast");

    player.elements["cast-captions-toggle"].click();
    assert.equal(player.elements["player-status"].textContent, "Could not change Chromecast captions");
    remote.editTracksInfo = (request, success) => {
        remote.activeTrackIds = request.activeTrackIds;
        success();
    };
    player.elements["cast-captions-toggle"].click();
    assert.equal(player.elements["player-status"].textContent, "Playing on Chromecast");
});

test("Cast synchronous seek and caption throws show safe feedback", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, seekThrow: true, captionThrow: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    player.elements["seek-back"].click();
    assert.equal(player.elements["player-status"].textContent, "Could not seek on Chromecast");
    player.elements["cast-captions-toggle"].click();
    assert.equal(player.elements["player-status"].textContent, "Could not change Chromecast captions");
    assert.doesNotMatch(player.elements["player-status"].textContent, /secret/);
});

test("Cast readiness, pending commands, and disposal clean listeners and reject stale callbacks", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, seekPending: true, captionPending: true, captions_url: "/captions",
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(player.elements["cast-captions-toggle"].hidden, false);
    await tick();
    const remote = cast.session.getMediaSession();
    assert.equal(player.elements["cast-captions-toggle"].hidden, false);
    player.elements["seek-back"].click();
    player.elements["seek-forward"].click();
    assert.equal(remote.seekCalls.length, 1);
    player.elements["cast-captions-toggle"].click();
    player.elements["cast-captions-toggle"].click();
    assert.equal(remote.editCalls.length, 1);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    remote.seekSuccess?.();
    remote.editSuccess?.();
    await tick();
    assert.equal(player.elements["cast-captions-toggle"].hidden, false);
    assert.equal(player.requests.some((request) => request.url === "/captions"), false);

    const resumed = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, currentCastMedia: "https://bucket.example/video.mp4",
    });
    await tick();
    resumed.video.dispatch("loadedmetadata");
    await tick();
    const resumeCast = resumed.context.window.cast;
    resumed.video.paused = false;
    resumeCast.context.sessionListener({ sessionState: "SESSION_RESUMED" });
    assert.equal(resumed.video.paused, true);
    assert.equal(resumed.elements["player-status"].textContent, "Playing on Chromecast");
    assert.equal(resumed.elements["cast-captions-toggle"].hidden, false);
    const resumedMedia = resumeCast.session.getMediaSession();
    assert.equal(typeof resumedMedia.updateListener, "function");
    resumed.context.window.MediaViewerPlayer.dispose();
    assert.equal(resumedMedia.updateListener, null);
    assert.equal(resumeCast.session.eventListeners["media-session"], undefined);
    assert.equal(resumed.elements["cast-captions-toggle"].hidden, false);
});

test("Cast end restores the captions button to local track state", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true, captions_enabled: false,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const button = player.elements["cast-captions-toggle"];
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    button.click();
    assert.equal(button.textContent, "Captions: On");
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "Captions: On");
    assert.equal(button.attributes["aria-pressed"], "true");
});

test("connecting Cast caption control cannot change local tracks", async () => {
    const load = deferred();
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true, captions_url: "/captions", castLoadDeferred: load,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const button = player.elements["cast-captions-toggle"];
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(button.disabled, true);
    button.click();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled"]);
    assert.equal(player.requests.some((request) => request.url === "/captions"), false);
    cast.context.sessionListener({ sessionState: "SESSION_ENDED" });
    load.reject(new Error("finish test"));
    await tick();
});

test("Cast stale command callbacks after receiver media replacement do not persist choices", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["https://bucket.example/en.vtt"] }), {
        testMediaFetch: true, captionPending: true, captions_url: "/captions",
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    const oldMedia = cast.session.getMediaSession();
    player.elements["cast-captions-toggle"].click();
    const replacement = player.makeMediaSession("https://bucket.example/video.mp4");
    replacement.media.tracks = oldMedia.media.tracks;
    cast.session.emitMediaSession(replacement);
    oldMedia.editSuccess?.();
    await tick();
    assert.equal(player.requests.some((request) => request.url === "/captions"), false);
    assert.equal(player.elements["cast-captions-toggle"].textContent, "Captions: Off");
});

test("Cast session waits for media source and loads it once when ready", async () => {
    const pending = deferred();
    const player = createPlayer((url) => url === "/media" ? pending.promise : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(cast.session.request, null);
    pending.resolve(media());
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(cast.session.request.media.contentId, "https://bucket.example/video.mp4");
    assert.equal(cast.session.request.currentTime, 0);
});

test("Cast media failure restores local controls without exposing SDK errors", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castLoadFailure: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(player.video.controls, false);
    assert.match(player.elements["player-status"].textContent, /Could not start casting/);
    assert.doesNotMatch(player.elements["player-status"].textContent, /failed/);
    assert.equal(cast.session.eventListeners["media-session"], undefined);
});

test("Cast synchronous load throw cleans session listeners and restores local controls", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castLoadThrows: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const cast = player.context.window.cast;
    cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    assert.equal(player.video.controls, false);
    assert.equal(cast.session.eventListeners["media-session"], undefined);
    assert.match(player.elements["player-status"].textContent, /Could not start casting/);
});

test("Cast resolved load error code restores local playback without leaking the code", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castLoadErrorCode: "LOAD_FAILED_SECRET" });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.context.window.cast.context.sessionListener({ sessionState: "SESSION_STARTED" });
    await tick();
    assert.equal(player.video.controls, false);
    assert.match(player.elements["player-status"].textContent, /Could not start casting/);
    assert.doesNotMatch(player.elements["player-status"].textContent, /LOAD_FAILED_SECRET/);
});

test("Cast SDK becoming available after media load remains supported", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castApiLate: true });
    await tick();
    assert.equal(typeof player.context.window.__onGCastApiAvailable, "function");
    player.context.window.__mockProvideCast();
    player.context.window.__onGCastApiAvailable(true);
    assert.equal(player.context.window.cast.context.setOptionsCalls, 1);
    player.context.window.__onGCastApiAvailable(true);
    assert.equal(player.context.window.cast.context.setOptionsCalls, 1);
});

test("unavailable Cast SDK leaves shared control visible and local playback usable", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castUnavailable: true });
    await tick();
    assert.equal(player.elements["cast-video"].hidden, false);
    assert.equal(player.elements["cast-video"].disabled, true);
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("play");
    assert.equal(player.video.paused, false);
});

test("Cast no-device state disables the shared control without hiding it", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castNoDevices: true });
    await tick();
    assert.equal(typeof player.context.document.head.callbackAtAppend, "function");
    assert.equal(player.elements["cast-video"].hidden, false);
    assert.equal(player.elements["cast-video"].disabled, true);
});

test("Cast initialization failure leaves local player usable", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true, castApiLate: true });
    await tick();
    player.context.window.__mockProvideCast();
    player.context.window.__onGCastApiAvailable(false);
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("play");
    assert.equal(player.video.paused, false);
    assert.equal(player.elements["player-status"].textContent, "");
});

test("media URL failures show safe retry and retry without duplicate source or tracks", async () => {
    let count = 0;
    const player = createPlayer((url) => url === "/media" ? Promise.resolve(++count === 1 ? { ok: false, status: 502 } : ok({ source_url: "https://bucket.example/video.mp4", subtitle_urls: ["https://bucket.example/en.vtt"] })) : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    assert.match(player.elements["player-status"]._html, /could not be loaded/i);
    player.context.document.getElementById("retry-video").click();
    await tick();
    assert.equal(player.video.children.filter((child) => child.tagName === "source").length, 1);
    assert.equal(player.video.children.filter((child) => child.tagName === "track").length, 1);
    assert.equal(player.video.loadCalls, 1);
});

test("network and malformed media responses fail without exposing response details", async () => {
    for (const fetcher of [() => Promise.reject(new Error("secret signed URL")), () => Promise.resolve(ok({ source_url: "" }))]) {
        const player = createPlayer((url) => url === "/media" ? fetcher() : Promise.resolve(ok()), { testMediaFetch: true });
        await tick();
        assert.match(player.elements["player-status"]._html, /could not be loaded/i);
        assert.doesNotMatch(player.elements["player-status"]._html, /secret|bucket\.example/);
        assert.equal(player.video.children.length, 0);
        assert.equal(player.video.loadCalls, 0);
    }
});

test("double retry clicks during a pending media request do not duplicate requests", async () => {
    const pending = deferred();
    let mediaCalls = 0;
    const player = createPlayer((url) => {
        if (url !== "/media") return Promise.resolve(ok());
        mediaCalls += 1;
        return mediaCalls === 1 ? Promise.resolve({ ok: false }) : pending.promise;
    }, { testMediaFetch: true });
    await tick();
    player.context.document.getElementById("retry-video").click();
    await tick();
    player.context.document.getElementById("retry-video").click();
    assert.equal(mediaCalls, 2);
    pending.resolve(media());
    await tick();
    assert.equal(player.video.children.filter((child) => child.tagName === "source").length, 1);
});

test("malformed JSON shows safe retry without attaching media", async () => {
    const player = createPlayer((url) => url === "/media"
        ? Promise.resolve({ ok: true, json: async () => { throw new Error("private response data"); } })
        : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    assert.match(player.elements["player-status"]._html, /could not be loaded/i);
    assert.doesNotMatch(player.elements["player-status"]._html, /private response data/);
    assert.equal(player.video.children.length, 0);
    assert.equal(player.video.loadCalls, 0);
});

test("media error retry preserves playback position and does not duplicate subtitle tracks", async () => {
    const player = createPlayer((url) => url === "/media"
        ? Promise.resolve(ok({
            source_url: "https://bucket.example/video.mp4",
            subtitle_urls: ["https://bucket.example/en.vtt", "https://bucket.example/fr.vtt"],
        }))
        : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(player.elements["play-pause"].disabled, false);
    player.video.currentTime = 42;
    player.video.dispatch("error");
    assert.equal(player.elements["play-pause"].disabled, true);
    player.context.document.getElementById("retry-video").click();
    assert.equal(player.elements["play-pause"].disabled, true);
    assert.equal(player.video.currentTime, 42);
    assert.equal(player.video.children.filter((child) => child.tagName === "source").length, 1);
    assert.equal(player.video.children.filter((child) => child.tagName === "track").length, 2);
});

const captionTracks = (player) => player.video.textTracks.tracks;
const captionPosts = (player) => player.requests.filter((request) => request.url === "/captions" && request.options.method === "POST");
const dispatchTrackChange = (player) => player.video.textTracks.dispatch("change");

test("local captions button toggles subtitle tracks and persists each user choice", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt", "/fr.vtt"] }), {
        testMediaFetch: true, captions_url: "/captions", captions_enabled: false,
    });
    const button = player.elements["cast-captions-toggle"];
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
    await tick();
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(button.disabled, false);
    button.click();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["showing", "disabled"]);
    assert.equal(button.textContent, "Captions: On");
    assert.equal(button.attributes["aria-pressed"], "true");
    button.click();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    assert.equal(button.textContent, "Captions: Off");
    await tick();
    assert.deepEqual(captionPosts(player).map(requestBody), [
        { captions_enabled: "true" }, { captions_enabled: "false" },
    ]);
});

test("native caption-menu changes synchronize the always-visible button without duplicate posts", async () => {
    const player = createPlayer(async () => media({ subtitle_urls: ["/en.vtt"] }), {
        testMediaFetch: true, captions_url: "/captions",
    });
    const button = player.elements["cast-captions-toggle"];
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);
    captionTracks(player)[0].mode = "showing";
    dispatchTrackChange(player);
    await tick();
    assert.equal(button.textContent, "Captions: On");
    assert.equal(button.attributes["aria-pressed"], "true");
    assert.equal(captionPosts(player).length, 1);
    player.elements["cast-captions-toggle"].click();
    await tick();
    assert.equal(button.textContent, "Captions: Off");
    assert.equal(captionPosts(player).length, 2);
});

test("captions button stays visible but disabled when local media has no subtitles", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    const button = player.elements["cast-captions-toggle"];
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true);
});

test("saved captions-on preference initializes first subtitle without posting", async () => {
    const player = createPlayer((url, options) => options.method === "GET" ? Promise.resolve(ok({ offset: null })) : Promise.resolve(ok()), {
        testMediaResponse: { subtitle_urls: ["/en.vtt", "/fr.vtt"] }, captions_url: "/captions", captions_enabled: true,
    });
    await tick();
    assert.equal(captionTracks(player).length, 2);
    assert.equal(player.video.children.filter((child) => child.tagName === "track")[0].default, true);
    assert.equal(captionTracks(player)[0].mode, "showing");
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["showing", "disabled"]);
    dispatchTrackChange(player);
    await tick();
    assert.equal(captionPosts(player).length, 0);
});

test("missing captions preference defaults off without posting initialization", async () => {
    const player = createPlayer((url, options) => options.method === "GET" ? Promise.resolve(ok({ offset: null })) : Promise.resolve(ok()), {
        testMediaResponse: { subtitle_urls: ["/en.vtt", "/fr.vtt"] }, captions_url: "/captions",
    });
    await tick();
    assert.equal(player.video.children.filter((child) => child.tagName === "track")[0].default, false);
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    assert.equal(captionPosts(player).length, 0);
});

test("saved captions-off preference initializes every subtitle disabled without posting", async () => {
    const player = createPlayer((url, options) => options.method === "GET" ? Promise.resolve(ok({ offset: null })) : Promise.resolve(ok()), {
        testMediaResponse: { subtitle_urls: ["/en.vtt", "/fr.vtt"] }, captions_url: "/captions", captions_enabled: false,
    });
    await tick();
    assert.equal(player.video.children.filter((child) => child.tagName === "track")[0].default, false);
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    assert.equal(captionPosts(player).length, 0);
});

test("caption menu transitions persist on and off, ignoring language and duplicate changes", async () => {
    const player = createPlayer((url, options) => url === "/progress" && options.method === "GET" ? Promise.resolve(ok({ offset: null })) : Promise.resolve(ok()), {
        testMediaResponse: { subtitle_urls: ["/en.vtt", "/fr.vtt"] }, captions_url: "/captions", captions_enabled: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const [english, french] = captionTracks(player);
    french.mode = "showing";
    dispatchTrackChange(player);
    english.mode = "disabled";
    dispatchTrackChange(player);
    await tick();
    assert.equal(captionPosts(player).length, 0, "switching languages while captions stay enabled is not a preference change");
    french.mode = "disabled";
    dispatchTrackChange(player);
    dispatchTrackChange(player);
    english.mode = "showing";
    dispatchTrackChange(player);
    french.mode = "showing";
    dispatchTrackChange(player);
    await tick();
    assert.deepEqual(captionPosts(player).map(requestBody), [
        { captions_enabled: "false" }, { captions_enabled: "true" },
    ]);
});

test("no-subtitle media and failed caption saves do not affect playback", async () => {
    const player = createPlayer((url, options) => url === "/media"
        ? Promise.resolve(ok({ source_url: "https://bucket.example/video.mp4", subtitle_urls: [] }))
        : url === "/captions" ? Promise.resolve({ ok: false }) : Promise.resolve(ok({ offset: null })), {
        captions_url: "/captions", captions_enabled: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(player.video.textTracks.length, 0);
    assert.equal(captionPosts(player).length, 0);
    player.video.textTracks.add({ kind: "metadata", mode: "disabled" });
    dispatchTrackChange(player);
    await tick();
    assert.equal(captionPosts(player).length, 0, "unrelated tracks are ignored");
    player.video.textTracks.tracks[0].mode = "showing";
    dispatchTrackChange(player);
    await tick();
    assert.equal(captionPosts(player).length, 0);
    player.video.textTracks.add({ kind: "subtitles", mode: "disabled" });
    dispatchTrackChange(player);
    await tick();
    player.video.dispatch("play");
    assert.equal(player.video.paused, false);
    assert.equal(captionPosts(player).length, 1);
});

test("rapid caption choices are serialized and retry restores latest local preference", async () => {
    const firstPost = deferred();
    let heldCaptionPost = false;
    const player = createPlayer((url, options) => url === "/progress" && options.method === "GET"
        ? Promise.resolve(ok({ offset: null }))
        : url === "/captions" && !heldCaptionPost ? (heldCaptionPost = true, firstPost.promise) : Promise.resolve(ok()), {
        testMediaResponse: { subtitle_urls: ["/en.vtt", "/fr.vtt"] }, captions_url: "/captions", captions_enabled: true,
    });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    const [english] = captionTracks(player);
    english.mode = "disabled";
    dispatchTrackChange(player);
    await tick();
    english.mode = "showing";
    dispatchTrackChange(player);
    await tick();
    assert.deepEqual(captionPosts(player).map(requestBody), [{ captions_enabled: "false" }]);
    firstPost.resolve(ok());
    await tick();
    assert.deepEqual(captionPosts(player).map(requestBody), [{ captions_enabled: "false" }, { captions_enabled: "true" }]);
    english.mode = "disabled";
    dispatchTrackChange(player);
    await tick();
    assert.deepEqual(captionPosts(player).map(requestBody), [
        { captions_enabled: "false" }, { captions_enabled: "true" }, { captions_enabled: "false" },
    ]);
    player.video.dispatch("error");
    player.context.document.getElementById("retry-video").click();
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    assert.deepEqual(captionTracks(player).map((track) => track.mode), ["disabled", "disabled"]);
    dispatchTrackChange(player);
    await tick();
    assert.equal(captionPosts(player).length, 3, "retry initialization does not overwrite or repost preference");
});

test("player init is idempotent and dispose clears timers and page listeners", async () => {
    const player = createPlayer(async () => ok());
    const api = player.context.window.MediaViewerPlayer;
    assert.equal(typeof api.init, "function");
    assert.equal(typeof api.dispose, "function");
    api.init();
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("play");
    player.video.dispatch("playing");
    assert.equal(player.intervals.size, 1);
    api.dispose();
    assert.equal(player.intervals.size, 0);
    assert.equal(typeof player.documentListeners.visibilitychange, "undefined");
    assert.equal(typeof player.windowListeners.pagehide, "undefined");
    api.dispose();
});

test("disposed page ignores an in-flight media response", async () => {
    const pending = deferred();
    const player = createPlayer((url) => url === "/media" ? pending.promise : Promise.resolve(ok()), { testMediaFetch: true });
    await tick();
    player.context.window.MediaViewerPlayer.dispose();
    pending.resolve(media());
    await tick();
    assert.equal(player.video.children.length, 0);
    assert.equal(player.video.loadCalls, 1, "dispose releases media element");
});

test("disposed ended callback cannot navigate after pending completion", async () => {
    const deletion = deferred();
    const player = createPlayer((url, options) => options.method === "DELETE" ? deletion.promise : Promise.resolve(ok()));
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.currentTime = 100;
    player.video.dispatch("ended");
    await tick();
    player.context.window.MediaViewerPlayer.dispose();
    deletion.resolve(ok());
    await tick();
    assert.deepEqual(player.navigations, []);
});

test("binge navigation clicks the boosted episode anchor", async () => {
    const player = createPlayer(async () => ok(), { htmx: true, nextAnchor: "/next" });
    await tick();
    player.video.dispatch("loadedmetadata");
    await tick();
    player.video.dispatch("ended");
    await player.context.window.MediaViewerPlayer.ready;
    await tick();
    assert.deepEqual(player.nextAnchorClicks, ["https://example.test/next"]);
    assert.deepEqual(player.navigations, []);
});

test("Cast reinitializes on an already-loaded SDK without duplicate options", async () => {
    const player = createPlayer(async () => media(), { testMediaFetch: true });
    await tick();
    const api = player.context.window.MediaViewerPlayer;
    const cast = player.context.window.cast;
    const firstListener = cast.context.sessionListener;
    assert.equal(cast.context.setOptionsCalls, 1);
    api.dispose();
    assert.equal(cast.context.sessionListener, null);
    api.init();
    assert.notEqual(cast.context.sessionListener, null);
    assert.notEqual(cast.context.sessionListener, firstListener);
    assert.equal(cast.context.setOptionsCalls, 1);
});

test("returning player waits for prior page progress writes before resume lookup", async () => {
    const firstPost = deferred();
    let firstPostHeld = false;
    const outgoing = createPlayer((url, options) => {
        if (url === "/progress" && options.method === "POST" && !firstPostHeld) {
            firstPostHeld = true;
            return firstPost.promise;
        }
        return Promise.resolve(url === "/progress" && options.method === "GET" ? ok({ offset: 0 }) : ok());
    });
    await tick();
    outgoing.video.dispatch("loadedmetadata");
    await tick();
    outgoing.video.currentTime = 19;
    outgoing.video.dispatch("play");
    outgoing.video.dispatch("playing");
    [...outgoing.intervals.values()][0]();
    await tick();
    outgoing.video.pause();
    outgoing.context.window.MediaViewerPlayer.dispose();

    const returning = createPlayer(async (url, options) =>
        url === "/progress" && options.method === "GET" ? ok({ offset: 42 }) : ok(),
    {}, outgoing.context.window.__mediaViewerPlayerShared);
    await tick();
    returning.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(returning.requests.some((request) => request.url === "/progress" && request.options.method === "GET"), false);
    firstPost.resolve(ok());
    await tick();
    await tick();
    assert.equal(returning.requests.some((request) => request.url === "/progress" && request.options.method === "GET"), true);
    assert.equal(returning.video.currentTime, 42);
});

test("returning player waits for a prior completion DELETE and viewing write", async () => {
    const deletion = deferred();
    const outgoing = createPlayer((url, options) =>
        options.method === "DELETE" ? deletion.promise : Promise.resolve(ok()),
    );
    await tick();
    outgoing.video.dispatch("loadedmetadata");
    await tick();
    outgoing.video.currentTime = 95;
    outgoing.video.dispatch("timeupdate");
    await tick();
    outgoing.context.window.MediaViewerPlayer.dispose();

    const returning = createPlayer(async (url, options) =>
        url === "/progress" && options.method === "GET" ? ok({ offset: 12 }) : ok(),
    {}, outgoing.context.window.__mediaViewerPlayerShared);
    await tick();
    returning.video.dispatch("loadedmetadata");
    await tick();
    assert.equal(returning.requests.some((request) => request.url === "/progress" && request.options.method === "GET"), false);
    deletion.resolve(ok());
    await tick();
    await tick();
    assert.equal(outgoing.requests.some((request) => request.url === "/viewed"), true);
    assert.equal(returning.requests.some((request) => request.url === "/progress" && request.options.method === "GET"), true);
    assert.equal(returning.video.currentTime, 12);
});

test("returning player keeps latest caption preference and serializes its save", async () => {
    const heldCaption = deferred();
    let holdFirstCaption = true;
    const outgoing = createPlayer((url) => url === "/captions" && holdFirstCaption
        ? (holdFirstCaption = false, heldCaption.promise)
        : Promise.resolve(ok()), {
        captions_url: "/captions",
        captions_enabled: true,
        testMediaResponse: { subtitle_urls: ["/en.vtt"] },
    });
    await tick();
    outgoing.video.dispatch("loadedmetadata");
    await tick();
    const outgoingTrack = outgoing.video.textTracks[0];
    outgoingTrack.mode = "disabled";
    outgoing.video.textTracks.dispatch("change");
    await tick();
    outgoing.context.window.MediaViewerPlayer.dispose();

    const returning = createPlayer(async () => ok(), {
        captions_url: "/captions",
        captions_enabled: true,
        testMediaResponse: { subtitle_urls: ["/en.vtt"] },
    }, outgoing.context.window.__mediaViewerPlayerShared);
    await tick();
    assert.equal(returning.video.textTracks[0].mode, "disabled");
    returning.video.dispatch("loadedmetadata");
    await tick();
    returning.video.textTracks[0].mode = "showing";
    returning.video.textTracks.dispatch("change");
    await tick();
    assert.equal(returning.requests.some((request) => request.url === "/captions"), false);
    let readySettled = false;
    returning.context.window.MediaViewerPlayer.ready.then(() => { readySettled = true; });
    await tick();
    assert.equal(readySettled, false);
    heldCaption.resolve(ok());
    await returning.context.window.MediaViewerPlayer.ready;
    await tick();
    assert.equal(readySettled, true);
    assert.equal(returning.requests.filter((request) => request.url === "/captions").length, 1);
});
