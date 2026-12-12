// SPDX-License-Identifier: GPL-3.0-only
// Model tests execute the real modules with a small Mutter/Shell substitute.
// They do not replace validation in a GNOME 51 Wayland session.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

class Signals {
    constructor() { this.signals = new Map(); this.nextId = 1; }
    connect(name, fn) {
        const id = this.nextId++;
        this.signals.set(id, {name, fn});
        return id;
    }
    disconnect(id) { assert.ok(this.signals.delete(id)); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals)
            if (signal.owner === owner) this.signals.delete(id);
    }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()])
            if (signal.name === name) signal.fn(this, ...args);
    }
}

class Cancellable {
    constructor() { this.cancelled = false; }
    cancel() { this.cancelled = true; }
    is_cancelled() { return this.cancelled; }
}

async function fixture(activeIndex = 1, logConsole = console) {
    const workspaces = [{id: 0}, {id: 1}, {id: 2}];
    const manager = Object.assign(new Signals(), {
        active: workspaces[activeIndex],
        get_workspace_by_index: index => workspaces[index],
        get_active_workspace() { return this.active; },
    });
    const display = new Signals();
    const windowManager = new Signals();
    const windowGroup = new Signals();
    const stage = Object.assign(new Signals(), {is_grabbed: false});
    const actors = [];
    const timers = new Map();
    let timerId = 0;
    const held = [];
    const Meta = {prefs_get_dynamic_workspaces: () => true,
        WindowType: {NORMAL: 0, DESKTOP: 1}, TabList: {NORMAL_ALL: 0}, MaximizeFlags: {BOTH: 3},
        SizeChange: {MAXIMIZE: 1, UNMAXIMIZE: 2, FULLSCREEN: 3, UNFULLSCREEN: 4}};
    const GLib = {
        PRIORITY_LOW: 0, PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
        timeout_add(_priority, _delay, fn) { timers.set(++timerId, fn); return timerId; },
        source_remove(id) { timers.delete(id); },
    };
    GLib.idle_add = (priority, fn) => GLib.timeout_add(priority, 0, fn);
    const overview = Object.assign(new Signals(), {
        visible: false, shown: 0,
        show() { this.visible = true; this.shown++; },
        hide() { this.visible = false; },
    });
    const extensionManager = Object.assign(new Signals(), {
        extensions: new Map(),
        lookup(uuid) { return this.extensions.get(uuid); },
    });
    const Main = {
        overview, extensionManager,
        activateWindow(window) { manager.active = window.get_workspace(); display.focus_window = window; },
        layoutManager: Object.assign(new Signals(), {primaryIndex: 0}),
        wm: {keepWorkspaceAlive: (workspace, duration) => held.push({workspace, duration})},
    };
    const context = vm.createContext({
        console: logConsole, print: logConsole.log, TextDecoder, TextEncoder,
        global: {workspace_manager: manager, display, window_manager: windowManager, window_group: windowGroup, stage,
            get_window_actors: () => [...actors], get_current_time: () => 123},
        setTimeout: (fn, delay) => GLib.timeout_add(0, delay, fn),
        clearTimeout: id => GLib.source_remove(id),
    });
    async function load(path, mocks, extraExports = '', dynamicModules = {}) {
        const module = new vm.SourceTextModule(readFileSync(resolve(__dirname, '..', path), 'utf8') + extraExports, {
            context,
            importModuleDynamically: async specifier => {
                if (!dynamicModules[specifier]) throw new Error(`Unexpected dynamic import: ${specifier}`);
                const exports = dynamicModules[specifier];
                const dependency = new vm.SyntheticModule(Object.keys(exports), function () {
                    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
                }, {context});
                await dependency.link(() => {});
                await dependency.evaluate();
                return dependency;
            },
        });
        await module.link(specifier => {
            const exports = mocks[specifier] || {default: {}};
            return new vm.SyntheticModule(Object.keys(exports), function () {
                for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
            }, {context});
        });
        await module.evaluate();
        return module.namespace;
    }
    let nextWindowId = 0;
    Object.assign(manager, {
        get_n_workspaces: () => workspaces.length,
        get_active_workspace_index: () => workspaces.indexOf(manager.active),
        reorders: 0,
        reorder_workspace(workspace, index) {
            this.reorders++;
            workspaces.splice(workspaces.indexOf(workspace), 1);
            workspaces.splice(index, 0, workspace);
            this.emit('workspaces-reordered');
        },
    });
    display.get_workspace_manager = () => manager;
    display.get_tab_list = () => actors.map(actor => actor.get_meta_window());
    display.get_primary_monitor = () => 0;
    function initializeWorkspace(workspace) {
        workspace.index = () => workspaces.indexOf(workspace);
        workspace.activate = () => {
            manager.active = workspace;
            manager.emit('active-workspace-changed');
        };
        workspace.list_windows = () => actors.map(actor => actor.get_meta_window())
            .filter(window => window.is_on_all_workspaces() || window.workspace === workspace);
        Object.defineProperty(workspace, 'n_windows', {get: () => workspace.list_windows().length});
        return workspace;
    }
    workspaces.forEach(initializeWorkspace);
    manager.append_new_workspace = () => {
        const workspace = initializeWorkspace({id: workspaces.length});
        workspaces.push(workspace);
        return workspace;
    };
    class Window extends Signals {
        constructor(title = 'Application', secondary = false, owned = true) {
            super();
            Object.assign(this, {id: ++nextWindowId, title, secondary, owned, type: 0, workspace: manager.active,
                requestedSticky: false, skip_taskbar: false, inhibits: 0, lowered: 0,
                minimized: false, fullscreen: false, above: false, maximized: 0});
            actors.push(Object.assign(new Signals(), {meta_window: this, mapped: true, get_meta_window: () => this}));
        }
        get_title() { return this.title; }
        get_id() { return this.id; }
        get window_type() { return this.type; }
        get maximized_horizontally() { return Boolean(this.maximized & 1); }
        get maximized_vertically() { return Boolean(this.maximized & 2); }
        get_monitor() { return this.secondary ? 1 : 0; }
        get_display() { return display; }
        get_compositor_private() { return actors.find(actor => actor.get_meta_window() === this); }
        get_transient_for() { return this.transient || null; }
        has_focus() { return Boolean(this.focused); }
        is_skip_taskbar() { return this.skip_taskbar; }
        is_always_on_all_workspaces() { return this.type === 1; }
        showing_on_its_workspace() { return !this.minimized && !this.inhibits; }
        get_work_area_for_monitor() { return {equal: () => true}; }
        change_workspace_by_index(index) { this.change_workspace(workspaces[index]); }
        get_window_type() { return this.type; }
        set_type(type) { this.type = type; }
        is_on_all_workspaces() { return this.type === 1 || this.requestedSticky || this.secondary; }
        get_workspace() { return this.is_on_all_workspaces() ? manager.active : this.workspace; }
        change_workspace(workspace) {
            if (!this.is_on_all_workspaces()) this.workspace = workspace;
            this.emit('workspace-changed');
        }
        stick() { this.requestedSticky = true; this.emit('notify::on-all-workspaces'); }
        unstick() {
            if (this.requestedSticky) {
                this.requestedSticky = false;
                this.emit('notify::on-all-workspaces');
            }
        }
        inhibit_mapped() { this.inhibits++; }
        uninhibit_mapped() { assert.ok(this.inhibits > 0); this.inhibits--; }
        hide_from_window_list() { this.skip_taskbar = true; }
        show_in_window_list() { this.skip_taskbar = false; }
        lower() {
            this.lowered++;
            const i = actors.findIndex(actor => actor.get_meta_window() === this);
            actors.unshift(...actors.splice(i, 1));
        }
        is_above() { return this.above; }
        make_above() { this.above = true; this.emit('notify::above'); }
        unmake_above() { this.above = false; this.emit('notify::above'); }
        unminimize() { this.minimized = false; this.emit('notify::minimized'); }
        is_fullscreen() { return this.fullscreen; }
        unmake_fullscreen() { this.fullscreen = false; this.emit('notify::fullscreen'); }
        get_maximize_flags() { return this.maximized; }
        unmaximize(...args) {
            assert.equal(args.length, 0, 'GNOME 51 unmaximize takes no arguments');
            this.maximized = 0;
            this.emit('notify::maximized-horizontally');
        }
        move_frame(_user, x, y) { this.position = [x, y]; }
    }
    return {workspaces, manager, display, actors, timers, held, Window, load,
        windowManager, windowGroup, stage, Meta, GLib, Main,
        add(window) { display.emit('window-created', window); return window; },
        switchTo(index) { manager.active = workspaces[index]; manager.emit('active-workspace-changed'); },
        flush() {
            const pending = [...timers.values()];
            timers.clear();
            pending.forEach(fn => fn());
        },
    };
}

async function behaviorsFixture(activeIndex = 0, primaryOnly = true) {
    const f = await fixture(activeIndex);
    const animationSettings = {enable_animations: true};
    f.Main.layoutManager.monitors = [{index: 0}, {index: 1}];
    f.Main.wm._shouldAnimate = () => true;
    f.Window.prototype.is_on_all_workspaces = function () {
        return this.type === 1 || this.requestedSticky || (primaryOnly && this.secondary);
    };
    f.Main.activateWindow = (window, _time, workspaceIndex) => {
        f.manager.active = workspaceIndex === undefined ? window.workspace : f.workspaces[workspaceIndex];
        for (const actor of f.actors)
            actor.get_meta_window().focused = false;
        window.focused = true;
        f.display.focus_window = window;
    };
    for (const workspace of f.workspaces)
        workspace.activate_with_focus = window => f.Main.activateWindow(window);
    const appendWorkspace = f.manager.append_new_workspace;
    f.manager.append_new_workspace = () => {
        const workspace = appendWorkspace();
        workspace.activate_with_focus = window => f.Main.activateWindow(window);
        return workspace;
    };
    const {MaximizeWorkspaceBehavior} = await f.load('maximizeWorkspace.js', {
        'gi://Meta': {default: f.Meta},
        'gi://Gio': {default: {Settings: class { get_boolean() { return primaryOnly; } }}},
        'gi://St': {default: {Settings: {get: () => animationSettings}}},
        'resource:///org/gnome/shell/ui/main.js': f.Main,
    });
    const behaviors = await f.load('workspaceBehaviors.js', {
        'gi://GLib': {default: f.GLib},
        'gi://Meta': {default: f.Meta},
        'resource:///org/gnome/shell/ui/main.js': f.Main,
        'resource:///org/gnome/shell/misc/extensionUtils.js': {ExtensionState: {ACTIVE: 1, ACTIVATING: 8, INACTIVE: 2}},
        './maximizeWorkspace.js': {MaximizeWorkspaceBehavior},
        './windowAttentionBell.js': {WindowAttentionBell: class { enable() {} disable() {} }},
        './dialogFocus.js': {DialogFocus: class { enable() {} disable() {} }},
    });
    const settings = Object.assign(new Signals(), {
        values: {'maximize-windows-to-workspace': true, 'overview-on-empty-workspace': true,
            'window-attention-system-bell': false, 'shell-dialog-focus': true},
        get_boolean(key) { return this.values[key]; },
        set_boolean(key, value) { this.values[key] = value; this.emit(`changed::${key}`, key); },
        get_double(key) { return this.values[key]; },
        set_double(key, value) { this.values[key] = value; this.emit(`changed::${key}`, key); },
    });
    return {...f, ...behaviors, MaximizeWorkspaceBehavior, settings, animationSettings};
}

test('empty workspace overview is deferred, coalesced, and never shown over occupied workspace', async () => {
    const f = await behaviorsFixture();
    f.add(new f.Window());
    f.flush();
    const behavior = new f.EmptyWorkspaceOverviewBehavior();
    behavior.enable();
    f.display.emit('window-left-monitor');
    f.flush();
    assert.equal(f.Main.overview.shown, 0);
    f.switchTo(1);
    f.display.emit('window-left-monitor');
    f.display.emit('window-left-monitor');
    assert.equal(f.Main.overview.shown, 0);
    assert.equal(f.timers.size, 1);
    f.flush();
    assert.equal(f.Main.overview.shown, 1);
    f.Main.overview.visible = false;
    f.switchTo(2);
    behavior.disable();
    f.flush();
    assert.equal(f.Main.overview.shown, 1, 'turning off cancels pending Overview');
});

test('empty workspace overview waits for a stage grab and rechecks the final workspace', async () => {
    const f = await behaviorsFixture(0);
    f.add(new f.Window());
    f.flush();
    const behavior = new f.EmptyWorkspaceOverviewBehavior();
    behavior.enable();
    f.stage.is_grabbed = true;
    f.switchTo(1);
    f.flush();
    assert.equal(f.Main.overview.shown, 0);
    assert.equal(f.stage.signals.size, 1);
    f.switchTo(0);
    f.stage.is_grabbed = false;
    f.stage.emit('notify::is-grabbed');
    f.flush();
    assert.equal(f.Main.overview.shown, 0);
    assert.equal(f.stage.signals.size, 0);
    f.stage.is_grabbed = true;
    f.switchTo(1);
    f.flush();
    f.stage.is_grabbed = false;
    f.stage.emit('notify::is-grabbed');
    f.flush();
    assert.equal(f.Main.overview.shown, 1);
    assert.equal(f.stage.signals.size, 0);
    f.Main.overview.visible = false;
    f.stage.emit('notify::is-grabbed');
    f.flush();
    assert.equal(f.Main.overview.shown, 1, 'dismissing Overview must not reopen it');
    behavior.disable();
});

for (const inOverview of [false, true]) {
    test(`closing the last window preserves native workspace selection (Overview: ${inOverview})`, async () => {
        const f = await behaviorsFixture(1);
        const closing = new f.Window('Closing');
        const survivor = new f.Window('Survivor');
        survivor.workspace = f.workspaces[0];
        const selected = f.manager.active;
        const behavior = new f.EmptyWorkspaceOverviewBehavior();
        behavior.enable();
        if (inOverview) {
            f.Main.overview.show();
            f.stage.is_grabbed = true;
        }
        f.actors.splice(f.actors.findIndex(actor => actor.get_meta_window() === closing), 1);
        f.display.emit('window-left-monitor');
        f.flush();
        assert.equal(f.manager.active, selected);
        assert.equal(survivor.workspace, f.workspaces[0]);
        assert.deepEqual(f.workspaces.map(workspace => workspace.id), [0, 1, 2]);
        assert.equal(f.manager.reorders, 0);
        assert.equal(f.Main.overview.shown, 1);
        behavior.disable();
        assert.equal(f.Main.overview.signals.size, 0);
        assert.equal(f.timers.size, 0);
    });
}

test('opening Overview on a deliberately selected empty workspace preserves selection', async () => {
    const f = await behaviorsFixture(0);
    const behavior = new f.EmptyWorkspaceOverviewBehavior();
    behavior.enable();
    f.Main.overview.show();
    f.Main.overview.emit('shown');
    f.switchTo(1);
    f.flush();
    assert.equal(f.manager.active, f.workspaces[1]);
    assert.equal(f.Main.overview.shown, 1);
    f.Main.overview.hide();
    f.flush();
    assert.equal(f.Main.overview.shown, 1);
    behavior.disable();
});

test('disabling empty workspace overview cancels a deferred stage-grab listener', async () => {
    const f = await behaviorsFixture(1);
    const behavior = new f.EmptyWorkspaceOverviewBehavior();
    behavior.enable();
    f.stage.is_grabbed = true;
    f.display.emit('window-left-monitor');
    f.flush();
    assert.equal(f.stage.signals.size, 1);
    behavior.disable();
    assert.equal(f.stage.signals.size, 0);
    f.stage.is_grabbed = false;
    f.stage.emit('notify::is-grabbed');
    f.flush();
    assert.equal(f.Main.overview.shown, 0);
});

test('startup windows are left alone and never replayed after startup', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Startup application');
    application.maximized = 3;
    f.Main.layoutManager._startingUp = true;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.windowManager.emit('map', {meta_window: application});
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.MAXIMIZE, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    f.Main.layoutManager._startingUp = false;
    f.Main.overview.emit('hidden');
    f.flush();
    assert.equal(application.workspace, companion.workspace);
    assert.equal(f.timers.size, 0);
    assert.equal(f.manager.reorders, 0);
    behavior.disable();
});

for (const fullscreen of [false, true]) {
    test(`new qualifying windows wait for Overview dismissal (fullscreen: ${fullscreen})`, async () => {
        const f = await behaviorsFixture();
        const companion = new f.Window('Editor');
        const application = new f.Window('New application');
        application.maximized = fullscreen ? 0 : 3;
        application.fullscreen = fullscreen;
        application.focused = true;
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        f.Main.overview.visible = true;
        f.windowManager.emit('map', {meta_window: application});
        f.flush();
        assert.equal(application.workspace, companion.workspace);
        f.Main.overview.visible = false;
        f.Main.overview.emit('hidden');
        assert.equal(application.workspace, f.workspaces[2]);
        assert.equal(f.manager.active, application.workspace);
        assert.equal(companion.workspace, f.workspaces[0]);
        assert.equal(f.manager.reorders, 0);
        behavior.disable();
    });
}

test('destroy and toggle off cancel delayed moves and clear remembered windows', async () => {
    const f = await behaviorsFixture();
    f.add(new f.Window());
    const application = new f.Window('Files', false, false);
    application.maximized = 3;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.flush();
    f.windowManager.emit('map', {meta_window: application});
    assert.equal(f.timers.size, 1);
    f.windowManager.emit('destroy', {meta_window: application});
    f.flush();
    assert.equal(f.manager.reorders, 0);
    f.windowManager.emit('map', {meta_window: application});
    behavior.disable();
    f.flush();
    assert.equal(f.manager.reorders, 0);
    assert.equal(Object.keys(behavior._windowidsPendingStability).length, 0);
    assert.equal(Object.keys(behavior._windowidsMaximized).length, 0);
});

async function bellFixture() {
    const f = await fixture();
    const played = [];
    const player = {play_from_theme: (...args) => played.push(args)};
    f.display.get_sound_player = () => player;
    f.Main.messageTray = new Signals();
    const controls = {audible: true};
    const {WindowAttentionBell} = await f.load('windowAttentionBell.js', {
        'gi://Gio': {default: {
            Cancellable: class { cancel() { this.cancelled = true; } },
            Settings: class { get_boolean() { return controls.audible; } },
        }},
        'gi://Meta': {default: {Window: f.Window}},
        'resource:///org/gnome/shell/ui/main.js': f.Main,
        'resource:///org/gnome/shell/ui/messageTray.js': {Urgency: {LOW: 0, NORMAL: 1, CRITICAL: 3}},
    });
    class WindowAttentionSource extends Signals {
        constructor(window) {
            super();
            this._window = window;
            this.policy = {enableSound: true};
            this.notifications = [];
            this.banners = 0;
        }
        addNotification(notification) {
            this.notifications.push(notification);
            this.emit('notification-added', notification);
            // This models GNOME 51's notification-request-banner ordering.
            if (notification.urgency !== 0) this.banners++;
        }
    }
    const behavior = new WindowAttentionBell();
    return {...f, behavior, played, player, controls, WindowAttentionSource,
        notify(window, {urgency = 1, sound = true} = {}) {
            const source = new WindowAttentionSource(window);
            source.policy.enableSound = sound;
            const notification = Object.assign(new Signals(), {source, urgency, acknowledged: false});
            notification.connect('activated', () => {
                window.focused = true;
                window.emit('focus');
            });
            f.Main.messageTray.emit('source-added', source);
            source.addNotification(notification);
            return {source, notification};
        },
    };
}

test('attention bell suppresses only the banner and retains unread notification and activation', async () => {
    const f = await bellFixture();
    const window = new f.Window('Files', false, false);
    window.demands_attention = true;
    const shellOwner = {};
    let shellRequests = 0;
    f.display.connectObject('window-demands-attention', () => shellRequests++, shellOwner);
    f.behavior.enable();
    const {source, notification} = f.notify(window);
    assert.equal(source.banners, 0);
    assert.equal(source.notifications[0], notification);
    assert.equal(notification.acknowledged, false);
    assert.equal(f.played.length, 1);
    assert.equal(f.played[0][0], 'bell-window-system');
    assert.equal(window.has_focus(), false, 'attention must never steal focus');
    f.display.emit('window-demands-attention', window);
    assert.equal(shellRequests, 1, 'Shell handlers remain connected');
    notification.emit('activated');
    assert.equal(window.has_focus(), true, 'explicit notification activation remains available');
    f.behavior.disable();
    f.display.emit('window-demands-attention', window);
    assert.equal(shellRequests, 2);
});

test('urgent and demands-attention coalesce per window until focus or both flags clear', async () => {
    const f = await bellFixture();
    const window = new f.Window('Files', false, false);
    f.behavior.enable();
    window.demands_attention = true;
    f.notify(window);
    window.urgent = true;
    f.notify(window);
    assert.equal(f.played.length, 1);
    window.demands_attention = false;
    window.emit('notify::demands-attention');
    f.notify(window);
    assert.equal(f.played.length, 1, 'remaining urgency is the same attention episode');
    window.urgent = false;
    window.emit('notify::urgent');
    window.urgent = true;
    f.notify(window);
    assert.equal(f.played.length, 2);
    const other = new f.Window('Terminal', false, false);
    other.urgent = true;
    f.notify(other);
    assert.equal(f.played.length, 3, 'different windows get independent bells');
    f.behavior.disable();
});

test('ordinary notifications and critical attention alerts remain unchanged', async () => {
    const f = await bellFixture();
    f.behavior.enable();
    const window = new f.Window('Files', false, false);
    const ordinary = new Signals();
    ordinary._window = window;
    f.Main.messageTray.emit('source-added', ordinary);
    const notification = {source: ordinary, urgency: 1};
    ordinary.emit('notification-added', notification);
    assert.equal(notification.urgency, 1);
    const critical = f.notify(window, {urgency: 3});
    assert.equal(critical.notification.urgency, 3);
    assert.equal(critical.source.banners, 1);
    assert.equal(f.played.length, 0);
    f.behavior.disable();
});

test('muted bell and application sound preserve banners without consuming an attention episode', async () => {
    const f = await bellFixture();
    f.behavior.enable();
    f.controls.audible = false;
    const window = new f.Window('Files', false, false);
    const muted = f.notify(window);
    assert.equal(muted.source.banners, 1);
    assert.equal(muted.notification.urgency, 1);
    assert.equal(muted.source.notifications[0], muted.notification);
    assert.equal(muted.notification.acknowledged, false);
    f.controls.audible = true;
    const silentApp = f.notify(new f.Window('Chat', false, false), {sound: false});
    assert.equal(silentApp.source.banners, 1);
    assert.equal(silentApp.notification.urgency, 1);
    assert.equal(silentApp.notification.acknowledged, false);
    assert.equal(f.played.length, 0);
    assert.equal(f.behavior._windows.size, 0);
    assert.equal(f.notify(window).source.banners, 0);
    assert.equal(f.played.length, 1, 'unmuting permits a bell for the same window');
    f.controls.audible = false;
    assert.equal(f.notify(window).source.banners, 1, 'muting an existing episode preserves banners');
    f.behavior.disable();
});

test('focused and skipped windows do not ring the attention bell', async () => {
    const f = await bellFixture();
    f.behavior.enable();
    const focused = new f.Window('Files', false, false);
    focused.focused = true;
    f.notify(focused);
    const skipped = new f.Window('Panel', false, false);
    skipped.skip_taskbar = true;
    f.notify(skipped);
    assert.equal(f.played.length, 0);
    f.behavior.disable();
});

test('sound request failure falls back to the original banner', async () => {
    const f = await bellFixture();
    f.player.play_from_theme = () => { throw new Error('Test sound failure'); };
    f.behavior.enable();
    const window = new f.Window('Files', false, false);
    const {source, notification} = f.notify(window);
    assert.equal(source.banners, 1);
    assert.equal(notification.urgency, 1);
    assert.equal(source.notifications[0], notification);
    assert.equal(f.behavior._windows.size, 0);
    assert.equal(f.notify(window).source.banners, 1, 'a failed bell must not suppress later banners');
    f.behavior.disable();
});

test('bell disable cleans up only its handlers and restores normal future banners', async () => {
    const f = await bellFixture();
    const window = new f.Window('Files', false, false);
    f.behavior.enable();
    const {source, notification} = f.notify(window);
    const cancellable = f.played[0][2];
    source.emit('destroy');
    assert.equal(source.signals.size, 0);
    window.emit('unmanaged');
    assert.equal(window.signals.size, 0);
    f.behavior.disable();
    assert.equal(cancellable.cancelled, true);
    assert.equal(f.Main.messageTray.signals.size, 0);
    assert.equal(f.behavior._sources.size, 0);
    assert.equal(f.behavior._windows.size, 0);
    assert.equal(source.notifications[0], notification, 'retained entries are not removed by the bell component');
    const normal = f.notify(new f.Window('Files', false, false));
    assert.equal(normal.source.banners, 1);
    f.behavior.enable();
    f.notify(new f.Window('Files', false, false));
    assert.equal(f.played.length, 2);
    f.behavior.disable();
});

test('unrecognised attention-source contract leaves GNOME banners intact', async () => {
    const f = await bellFixture();
    f.behavior.enable();
    const source = new f.WindowAttentionSource({});
    f.Main.messageTray.emit('source-added', source);
    const notification = {source, urgency: 1};
    source.addNotification(notification);
    assert.equal(source.banners, 1);
    assert.equal(notification.urgency, 1);
    assert.equal(f.played.length, 0);
    f.behavior.disable();
});


for (const primaryOnly of [true, false]) {
    test(`maximize and restore ordinary apps, including Files (primary only: ${primaryOnly})`, async () => {
        const f = await behaviorsFixture(0, primaryOnly);
        const companion = new f.Window('Editor');
        const browser = new f.Window('Files');
        browser.get_gtk_application_id = () => 'org.gnome.Nautilus';
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        f.flush();
        browser.maximized = 3;
        f.windowManager.emit('size-change', {meta_window: browser}, f.Meta.SizeChange.MAXIMIZE, {});
        f.windowManager.emit('size-changed', {meta_window: browser});
        f.flush();
        assert.notEqual(browser.workspace, companion.workspace);
        browser.maximized = 0;
        f.windowManager.emit('size-change', {meta_window: browser}, f.Meta.SizeChange.UNMAXIMIZE, {});
        f.windowManager.emit('size-changed', {meta_window: browser});
        f.flush();
        assert.equal(browser.workspace, companion.workspace);
        behavior.disable();
        assert.equal(f.windowManager.signals.size, 0);
        assert.equal(f.Main.overview.signals.size, 0);
        assert.equal(f.timers.size, 0);
    });
}

test('fullscreen and restore regroup windows without reserving workspace 1', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Browser');
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.flush();
    application.fullscreen = true;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.FULLSCREEN, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    assert.notEqual(application.workspace, companion.workspace);
    application.fullscreen = false;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.UNFULLSCREEN, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    assert.equal(application.workspace, companion.workspace);
    behavior.disable();
});

test('separation and restore move only the target window and preserve workspace order', async () => {
    const f = await behaviorsFixture();
    const source = f.workspaces[0];
    const order = [...f.workspaces];
    const companion = new f.Window('Editor');
    const unrelated = new f.Window('Other task');
    unrelated.workspace = f.workspaces[1];
    const application = new f.Window('Application');
    application.focused = true;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    behavior.placeOnWorkspace(application);
    assert.equal(application.workspace, order[2]);
    assert.equal(f.manager.active, application.workspace);
    assert.equal(f.display.focus_window, application);
    assert.equal(companion.workspace, source);
    assert.equal(unrelated.workspace, order[1]);
    behavior.backto(application);
    assert.equal(application.workspace, source, 'restore to the origin rather than the nearest occupied workspace');
    assert.equal(f.manager.active, source);
    assert.deepEqual(f.workspaces, order);
    assert.equal(companion.workspace, source);
    assert.equal(unrelated.workspace, order[1]);
    assert.equal(f.manager.reorders, 0);
    behavior.disable();
});

for (const removedSource of [false, true]) {
    test(`restore respects manual moves and removed origins (removed origin: ${removedSource})`, async () => {
        const f = await behaviorsFixture();
        new f.Window('Editor');
        const application = new f.Window('Application');
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        behavior.placeOnWorkspace(application);
        if (removedSource)
            f.workspaces.splice(0, 1);
        else
            application.change_workspace(f.workspaces[1]);
        const workspace = application.workspace;
        behavior.backto(application);
        assert.equal(application.workspace, workspace);
        assert.equal(f.manager.reorders, 0);
        assert.equal(Object.keys(behavior._windowidsMaximized).length, 0);
        behavior.disable();
    });
}

for (const dynamic of [false, true]) {
    test(`an occupied trailing workspace is left alone (dynamic workspaces: ${dynamic})`, async () => {
        const f = await behaviorsFixture();
        f.Meta.prefs_get_dynamic_workspaces = () => dynamic;
        const companion = new f.Window('Editor');
        const unrelated = new f.Window('Other task');
        unrelated.workspace = f.workspaces[2];
        const application = new f.Window('Application');
        const order = [...f.workspaces];
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        behavior.placeOnWorkspace(application);
        assert.equal(f.workspaces.length, dynamic ? 4 : 3);
        assert.equal(application.workspace, dynamic ? f.workspaces[3] : companion.workspace);
        assert.equal(unrelated.workspace, order[2]);
        assert.deepEqual(f.workspaces.slice(0, 3), order);
        assert.equal(f.manager.reorders, 0);
        behavior.disable();
    });
}

for (const primaryOnly of [false, true]) {
    test(`secondary-monitor windows respect workspace mode (primary only: ${primaryOnly})`, async () => {
        const f = await behaviorsFixture(0, primaryOnly);
        const companion = new f.Window('Secondary editor', true);
        const application = new f.Window('Secondary application', true);
        application.focused = true;
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        behavior.placeOnWorkspace(application);
        assert.equal(application.workspace, primaryOnly ? companion.workspace : f.workspaces[2]);
        assert.equal(companion.workspace, f.workspaces[0]);
        behavior.backto(application);
        assert.equal(application.workspace, companion.workspace);
        assert.equal(f.manager.reorders, 0);
        behavior.disable();
    });
}

test('background placement and restore preserve the focused window and active workspace', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Background application');
    f.Main.activateWindow(companion);
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    behavior.placeOnWorkspace(application);
    assert.equal(application.workspace, f.workspaces[2]);
    assert.equal(f.manager.active, companion.workspace);
    assert.equal(f.display.focus_window, companion);
    behavior.backto(application);
    assert.equal(application.workspace, companion.workspace);
    assert.equal(f.display.focus_window, companion);
    assert.equal(f.manager.active, companion.workspace);
    behavior.disable();
});

test('delayed placement does not follow the user to another workspace', async () => {
    const f = await behaviorsFixture();
    new f.Window('Editor');
    const application = new f.Window('New maximized application');
    application.maximized = 3;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.windowManager.emit('map', {meta_window: application});
    f.switchTo(1);
    f.flush();
    assert.equal(application.workspace, f.workspaces[0]);
    assert.equal(f.manager.active, f.workspaces[1]);
    behavior.disable();
});

test('minimize, unminimize, and closing leave placement and navigation to GNOME', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Application');
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    behavior.placeOnWorkspace(application);
    const destination = application.workspace;
    application.minimized = true;
    f.windowManager.emit('minimize', {meta_window: application});
    application.minimized = false;
    f.windowManager.emit('unminimize', {meta_window: application});
    assert.equal(application.workspace, destination);
    assert.ok(behavior._windowidsMaximized[application.get_id()]);
    const active = f.manager.active;
    f.windowManager.emit('destroy', {meta_window: application});
    assert.equal(companion.workspace, f.workspaces[0]);
    assert.equal(application.workspace, destination);
    assert.equal(f.manager.active, active);
    assert.equal(Object.keys(behavior._windowidsMaximized).length, 0);
    assert.equal(f.manager.reorders, 0);
    behavior.disable();
});

test('enabling placement leaves existing maximized windows and solo windows alone', async () => {
    const f = await behaviorsFixture();
    const application = new f.Window('Existing application');
    application.maximized = 3;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.flush();
    assert.equal(application.workspace, f.workspaces[0]);
    behavior.placeOnWorkspace(application);
    assert.equal(application.workspace, f.workspaces[0]);
    assert.equal(f.workspaces.length, 3);
    behavior.disable();
});

test('resize placement waits for Mutter to finish and is cancelled when the window closes', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Application');
    application.maximized = 3;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.MAXIMIZE, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    assert.equal(application.workspace, companion.workspace, 'do not move inside the resize signal');
    assert.equal(f.timers.size, 1);
    f.windowManager.emit('destroy', {meta_window: application});
    f.flush();
    assert.equal(application.workspace, companion.workspace);
    assert.equal(f.timers.size, 0);
    behavior.disable();
});

test('leaving fullscreen while still maximized preserves the original placement', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Application');
    application.maximized = 3;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    behavior.placeOnWorkspace(application);
    const destination = application.workspace;
    application.fullscreen = true;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.FULLSCREEN, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    application.fullscreen = false;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.UNFULLSCREEN, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    assert.equal(application.workspace, destination);
    application.maximized = 0;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.UNMAXIMIZE, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    assert.equal(application.workspace, companion.workspace);
    behavior.disable();
});

test('restore is not lost when Overview placement precedes the new-window delay', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Application');
    application.maximized = 3;
    application.focused = true;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.Main.overview.visible = true;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.MAXIMIZE, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    f.windowManager.emit('map', {meta_window: application});
    f.Main.overview.visible = false;
    f.Main.overview.emit('hidden');
    assert.notEqual(application.workspace, companion.workspace);
    application.maximized = 0;
    f.windowManager.emit('size-change', {meta_window: application}, f.Meta.SizeChange.UNMAXIMIZE, {});
    f.windowManager.emit('size-changed', {meta_window: application});
    f.flush();
    assert.equal(application.workspace, companion.workspace, 'a pending map timer must not swallow restore');
    behavior.disable();
});

test('new maximized windows wait for real mapping and preserve focus given before placement', async () => {
    const f = await behaviorsFixture();
    const companion = new f.Window('Editor');
    const application = new f.Window('Application');
    application.maximized = 3;
    const actor = application.get_compositor_private();
    actor.mapped = false;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    f.windowManager.emit('map', actor);
    f.flush();
    assert.equal(application.workspace, companion.workspace, 'do not move a window whose actor is not mapped');
    assert.equal(actor.signals.size, 2);
    f.Main.activateWindow(application);
    actor.mapped = true;
    actor.emit('notify::mapped');
    f.flush();
    assert.equal(application.workspace, f.workspaces[2]);
    assert.equal(f.manager.active, application.workspace);
    assert.equal(f.display.focus_window, application);
    assert.equal(actor.signals.size, 0);
    behavior.disable();
});

for (const close of [false, true]) {
    test(`waiting for mapping is cancelled on ${close ? 'close' : 'disable'}`, async () => {
        const f = await behaviorsFixture();
        const companion = new f.Window('Editor');
        const application = new f.Window('Application');
        application.maximized = 3;
        const actor = application.get_compositor_private();
        actor.mapped = false;
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        f.windowManager.emit('map', actor);
        f.flush();
        if (close)
            f.windowManager.emit('destroy', actor);
        else
            behavior.disable();
        actor.mapped = true;
        actor.emit('notify::mapped');
        f.flush();
        assert.equal(application.workspace, companion.workspace);
        assert.equal(actor.signals.size, 0);
        assert.equal(f.timers.size, 0);
        assert.equal(Object.keys(behavior._windowidsPendingMap).length, 0);
        if (close)
            behavior.disable();
    });
}

for (const [animations, primaryOnly, monitorCount] of [[false, false, 2], [true, false, 2], [false, true, 2], [false, false, 1]]) {
    test(`workspace animation guard is scoped (animations: ${animations}, primary only: ${primaryOnly}, monitors: ${monitorCount})`, async () => {
        const f = await behaviorsFixture(0, primaryOnly);
        f.animationSettings.enable_animations = animations;
        f.Main.layoutManager.monitors.length = monitorCount;
        const original = f.Main.wm._shouldAnimate;
        const descriptor = Object.getOwnPropertyDescriptor(f.Main.wm, '_shouldAnimate');
        const guarded = !animations && !primaryOnly && monitorCount > 1;
        const workspace = {activate_with_focus(window, time) {
            assert.equal(f.Main.wm._shouldAnimate(), !guarded);
            assert.equal(time, 123);
        }};
        const behavior = new f.MaximizeWorkspaceBehavior();
        behavior.enable();
        behavior._activateWorkspaceWithFocus(workspace, new f.Window());
        assert.equal(f.Main.wm._shouldAnimate, original);
        assert.deepEqual(Object.getOwnPropertyDescriptor(f.Main.wm, '_shouldAnimate'), descriptor);
        assert.equal(f.animationSettings.enable_animations, animations);
        behavior.disable();
    });
}

test('animation guard restores an inherited method after an activation error', async () => {
    const f = await behaviorsFixture(0, false);
    f.animationSettings.enable_animations = false;
    delete f.Main.wm._shouldAnimate;
    const prototype = {_shouldAnimate() { return true; }};
    Object.setPrototypeOf(f.Main.wm, prototype);
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    const workspace = {activate_with_focus() { throw new Error('Test activation failure'); }};
    assert.throws(() => behavior._activateWorkspaceWithFocus(workspace, new f.Window()), /Test activation failure/);
    assert.equal(f.Main.wm._shouldAnimate, prototype._shouldAnimate);
    assert.equal(Object.hasOwn(f.Main.wm, '_shouldAnimate'), false);
    assert.equal(f.Main.wm._shouldAnimate(), true);
    behavior.disable();
});

test('animation guard preserves a reentrant extension override and stops suppressing animation', async () => {
    const f = await behaviorsFixture(0, false);
    f.animationSettings.enable_animations = false;
    const behavior = new f.MaximizeWorkspaceBehavior();
    behavior.enable();
    let replacement;
    const workspace = {activate_with_focus() {
        const prior = f.Main.wm._shouldAnimate;
        replacement = function (...args) { return prior.apply(this, args); };
        f.Main.wm._shouldAnimate = replacement;
        assert.equal(replacement(), false);
    }};
    behavior._activateWorkspaceWithFocus(workspace, new f.Window());
    assert.equal(f.Main.wm._shouldAnimate, replacement);
    assert.equal(replacement(), true);
    behavior.disable();
});

test('four preferences toggle independently and release all resources', async () => {
    const f = await behaviorsFixture();
    const controller = new f.WorkspaceBehaviors(f.settings);
    controller.enable();
    assert.equal(controller._components.length, 4);
    assert.equal(f.windowManager.signals.size, 4);
    f.settings.set_boolean('maximize-windows-to-workspace', false);
    assert.equal(f.windowManager.signals.size, 0);
    f.switchTo(1);
    f.flush();
    assert.equal(f.Main.overview.shown, 1);
    f.settings.set_boolean('overview-on-empty-workspace', false);
    f.Main.overview.visible = false;
    f.switchTo(2);
    f.flush();
    assert.equal(f.Main.overview.shown, 1);
    f.settings.set_boolean('maximize-windows-to-workspace', true);
    assert.equal(f.windowManager.signals.size, 4);
    f.settings.set_boolean('window-attention-system-bell', true);
    assert.equal(controller._components[2].running, true);
    controller.disable();
    for (const owner of [f.windowManager, f.Main.overview, f.display, f.stage,
        f.Main.layoutManager, f.Main.extensionManager, f.settings])
        assert.equal(owner.signals.size, 0);
    assert.equal(f.timers.size, 0);
    controller.enable();
    assert.equal(f.windowManager.signals.size, 4);
    controller.disable();
    assert.equal(f.timers.size, 0);
});

test('standalone extensions take precedence for all three behaviors', async () => {
    const f = await behaviorsFixture();
    f.settings.values['window-attention-system-bell'] = true;
    const controller = new f.WorkspaceBehaviors(f.settings);
    for (const component of controller._components.filter(component => component.uuid))
        f.Main.extensionManager.extensions.set(component.uuid, {uuid: component.uuid, state: 1});
    controller.enable();
    assert.ok(controller._components.filter(component => component.uuid).every(component => !component.running));
    assert.equal(controller._components[3].running, true);
    for (const component of controller._components.filter(component => component.uuid)) {
        const extension = {uuid: component.uuid, state: 2};
        f.Main.extensionManager.extensions.set(extension.uuid, extension);
        f.Main.extensionManager.emit('extension-state-changed', extension);
        assert.equal(component.running, true);
        extension.state = 8;
        f.Main.extensionManager.emit('extension-state-changed', extension);
        assert.equal(component.running, false);
    }
    controller.disable();
    assert.equal(f.timers.size, 0);
});

test('disable during Shell startup removes its deferred activation', async () => {
    const f = await behaviorsFixture();
    f.Main.layoutManager._startingUp = true;
    const controller = new f.WorkspaceBehaviors(f.settings);
    controller.enable();
    assert.ok(controller._components.every(component => !component.running));
    assert.equal(f.Main.layoutManager.signals.size, 1);
    controller.disable();
    f.Main.layoutManager._startingUp = false;
    f.Main.layoutManager.emit('startup-complete');
    assert.equal(f.Main.layoutManager.signals.size, 0);
    assert.equal(f.windowManager.signals.size, 0);
    assert.equal(f.timers.size, 0);
});

test('preferences expose exactly the four independent schema switches', async () => {
    const f = await fixture();
    const rows = [];
    const bound = [];
    class Container { add() {} }
    const settings = {bind(...args) { bound.push(args); }};
    const {default: Preferences} = await f.load('prefs.js', {
        'gi://Adw': {default: {PreferencesPage: Container, PreferencesGroup: Container,
            SwitchRow: class {constructor(options) {rows.push(options);}}}},
        'gi://Gio': {default: {SettingsBindFlags: {DEFAULT: 0}}},
        'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js': {
            ExtensionPreferences: class {getSettings() {return settings;}}},
    });
    new Preferences().fillPreferencesWindow(new Container());
    assert.equal(rows.length, 4);
    assert.deepEqual(bound.map(args => args[0]), [
        'maximize-windows-to-workspace', 'overview-on-empty-workspace', 'window-attention-system-bell', 'shell-dialog-focus']);
    assert.ok(bound.every(args => args[2] === 'active'));
});

async function dialogFixture() {
    const f = await fixture();
    class Actor extends Signals {
        constructor(options = {}) {
            super();
            Object.assign(this, {children: [], parent: null, visible: true, mapped: true,
                reactive: true, can_focus: false, focused: 0, clicked: 0}, options);
        }
        add(child) { this.children.push(child); child.parent = this; this.emit('child-added', child); return child; }
        get_parent() { return this.parent; }
        get_children() { return [...this.children]; }
        contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
        grab_key_focus() { this.focused++; f.stage.key_focus = this; f.stage.emit('notify::key-focus'); }
    }
    class Button extends Actor { constructor(options = {}) { super({can_focus: true, ...options}); } }
    class Text extends Actor {}
    class Entry extends Actor {
        constructor(options = {}) {
            super({can_focus: true, ...options});
            this.clutter_text = this.add(new Text({editable: true, password_char: 0}));
        }
    }
    class PasswordEntry extends Entry {}
    class Dialog extends Actor {
        constructor() {
            super();
            this.state = 1;
            this.dialogLayout = this.add(new Actor());
            this.buttonLayout = this.dialogLayout.add(new Actor());
            this.dialogLayout.initialKeyFocus = this.dialogLayout;
        }
    }
    f.stage.get_key_focus = () => f.stage.key_focus ?? null;
    f.Main.modalActorFocusStack = [];
    const {DialogFocus} = await f.load('dialogFocus.js', {
        'gi://Clutter': {default: {Text}}, 'gi://GLib': {default: f.GLib},
        'gi://St': {default: {Button, Entry, PasswordEntry}},
        'resource:///org/gnome/shell/ui/main.js': f.Main,
        'resource:///org/gnome/shell/ui/modalDialog.js': {ModalDialog: Dialog, State: {OPENED: 1, OPENING: 2}},
    });
    const behavior = new DialogFocus();
    const dialog = new Dialog();
    f.Main.modalActorFocusStack.push({actor: dialog});
    const first = dialog.buttonLayout.add(new Button());
    const second = dialog.buttonLayout.add(new Button());
    return {...f, Actor, Button, Entry, PasswordEntry, Text, Dialog, behavior, dialog, first, second};
}

test('Shell dialog fallback focuses the first button without activating it', async () => {
    const f = await dialogFixture();
    f.stage.key_focus = f.dialog.dialogLayout;
    f.behavior.enable();
    f.flush();
    assert.equal(f.stage.key_focus, f.first);
    assert.equal(f.first.focused, 1);
    assert.equal(f.first.clicked, 0);
    f.flush();
    assert.equal(f.first.focused, 1, 'the repair does not create a focus loop');
    f.behavior.disable();
});

test('a working button focus is left unchanged on keyboard invocation', async () => {
    const f = await dialogFixture();
    f.stage.key_focus = f.second;
    f.behavior.enable();
    f.flush();
    assert.equal(f.stage.key_focus, f.second);
    assert.equal(f.first.focused + f.second.focused, 0);
    f.behavior.disable();
});

test('Shell dialog fallback preserves text entry, editable text and selected text', async () => {
    for (const type of ['entry', 'editable', 'selectable']) {
        const f = await dialogFixture();
        const input = f.dialog.dialogLayout.add(type === 'entry' ? new f.Entry() :
            new f.Text({[type]: true}));
        f.stage.key_focus = input;
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, input);
        assert.equal(f.first.focused, 0);
        f.behavior.disable();
    }
});

test('a dialog with a designated input repairs that input rather than choosing a button', async () => {
    const f = await dialogFixture();
    const input = f.dialog.dialogLayout.add(new f.Entry());
    f.dialog._initialKeyFocus = input;
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, input);
    assert.equal(f.first.focused, 0);
    f.behavior.disable();
});

test('an undesignated nested password entry takes priority over buttons and a designated ordinary input', async () => {
    const f = await dialogFixture();
    const ordinary = f.dialog.dialogLayout.add(new f.Entry());
    f.dialog._initialKeyFocus = ordinary;
    const content = f.dialog.dialogLayout.add(new f.Actor());
    const input = content.add(new f.PasswordEntry());
    f.stage.key_focus = f.dialog.dialogLayout;
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, input);
    assert.equal(ordinary.focused + f.first.focused + f.second.focused, 0);
    f.flush();
    assert.equal(input.focused, 1, 'password repair does not loop');
    f.behavior.disable();
});

test('masked entry and editable masked text receive password focus', async () => {
    for (const kind of ['entry', 'text']) {
        const f = await dialogFixture();
        const input = f.dialog.dialogLayout.add(kind === 'entry' ? new f.Entry() :
            new f.Text({editable: true, can_focus: true}));
        const text = kind === 'entry' ? input.clutter_text : input;
        text.password_char = '\u25cf';
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, input);
        assert.equal(f.first.focused, 0);
        f.behavior.disable();
    }
});

test('unavailable password entries fall back to the first button', async () => {
    for (const options of [{visible: false}, {mapped: false}, {reactive: false}, {can_focus: false}, {editable: false}]) {
        const f = await dialogFixture();
        const input = f.dialog.dialogLayout.add(new f.PasswordEntry(options));
        if ('editable' in options)
            input.clutter_text.editable = options.editable;
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, f.first);
        assert.equal(input.focused, 0);
        f.behavior.disable();
    }
});

test('disabled masked entries do not expose their focusable text as a fallback target', async () => {
    const f = await dialogFixture();
    const input = f.dialog.dialogLayout.add(new f.Entry({reactive: false}));
    Object.assign(input.clutter_text, {can_focus: true, password_char: '\u25cf'});
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, f.first);
    assert.equal(input.clutter_text.focused, 0);
    f.behavior.disable();
});

test('password entries in hidden or unmapped containers are skipped', async () => {
    for (const options of [{visible: false}, {mapped: false}]) {
        const f = await dialogFixture();
        const content = f.dialog.dialogLayout.add(new f.Actor(options));
        const input = content.add(new f.PasswordEntry());
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, f.first);
        assert.equal(input.focused, 0);
        f.behavior.disable();
    }
});

test('password search preserves existing button focus and password text focus', async () => {
    for (const kind of ['button', 'password text']) {
        const f = await dialogFixture();
        const input = f.dialog.dialogLayout.add(new f.PasswordEntry());
        const focus = kind === 'button' ? f.second : input.clutter_text;
        f.stage.key_focus = focus;
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, focus);
        assert.equal(input.focused + f.first.focused + f.second.focused, 0);
        f.behavior.disable();
    }
});

test('lost password focus returns to the first available password field', async () => {
    const f = await dialogFixture();
    const input = f.dialog.dialogLayout.add(new f.PasswordEntry());
    const second = f.dialog.dialogLayout.add(new f.PasswordEntry());
    f.stage.key_focus = second.clutter_text;
    f.behavior.enable(); f.flush();
    f.stage.key_focus = f.dialog;
    f.stage.emit('notify::key-focus'); f.flush();
    assert.equal(f.stage.key_focus, input);
    assert.equal(f.first.focused, 0);
    f.behavior.disable();
});

test('ordinary undesignated text fields do not replace the button fallback', async () => {
    for (const passwordChar of [0, '', '\0']) {
        const f = await dialogFixture();
        const input = f.dialog.dialogLayout.add(new f.Entry());
        input.clutter_text.password_char = passwordChar;
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, f.first);
        assert.equal(input.focused, 0);
        f.behavior.disable();
    }
});

test('password search is limited to the topmost dialog', async () => {
    const f = await dialogFixture();
    const input = f.dialog.dialogLayout.add(new f.PasswordEntry());
    const nested = new f.Dialog();
    const button = nested.buttonLayout.add(new f.Button());
    f.Main.modalActorFocusStack.push({actor: nested});
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, button);
    assert.equal(input.focused, 0);
    f.behavior.disable();
});

test('hidden, unmapped and disabled buttons are skipped', async () => {
    for (const options of [{visible: false}, {mapped: false}, {reactive: false}, {can_focus: false}]) {
        const f = await dialogFixture();
        Object.assign(f.first, options);
        f.behavior.enable(); f.flush();
        assert.equal(f.stage.key_focus, f.second);
        f.behavior.disable();
    }
});

test('only the topmost Shell modal dialog can receive repaired focus', async () => {
    const f = await dialogFixture();
    const nested = new f.Dialog();
    const button = nested.buttonLayout.add(new f.Button());
    f.Main.modalActorFocusStack.push({actor: nested});
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, button);
    assert.equal(f.first.focused, 0);
    f.behavior.disable();
});

test('the fallback leaves non-dialog Shell grabs and application focus untouched', async () => {
    const f = await dialogFixture();
    const menu = new f.Actor();
    f.Main.modalActorFocusStack.push({actor: menu});
    const input = new f.Entry();
    f.stage.key_focus = input;
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, input);
    assert.equal(f.first.focused, 0);
    f.behavior.disable();
});

test('buttons added after an asynchronous dialog load receive focus', async () => {
    const f = await dialogFixture();
    f.dialog.buttonLayout.children = [];
    f.behavior.enable(); f.flush();
    assert.equal(f.stage.key_focus, undefined);
    f.dialog.buttonLayout.add(f.first);
    f.flush();
    assert.equal(f.stage.key_focus, f.first);
    f.behavior.disable();
});

test('focus lost after a popup opens is repaired on the next idle', async () => {
    const f = await dialogFixture();
    f.stage.key_focus = f.first;
    f.behavior.enable(); f.flush();
    f.stage.key_focus = f.dialog;
    f.stage.emit('notify::key-focus'); f.flush();
    assert.equal(f.stage.key_focus, f.first);
    f.behavior.disable();
});

test('closing a dialog before its queued repair prevents late focus changes', async () => {
    const f = await dialogFixture();
    f.behavior.enable();
    f.dialog.state = 3;
    f.Main.modalActorFocusStack.pop();
    f.flush();
    assert.equal(f.first.focused, 0);
    assert.equal(f.dialog.buttonLayout.signals.size, 0);
    f.behavior.disable();
});

test('disabling dialog focus cancels pending work and removes its handlers', async () => {
    const f = await dialogFixture();
    f.behavior.enable(); f.flush();
    f.stage.key_focus = f.dialog;
    f.stage.emit('notify::key-focus');
    f.behavior.disable(); f.flush();
    assert.equal(f.stage.key_focus, f.dialog);
    assert.equal(f.stage.signals.size, 0);
    assert.equal(f.Main.layoutManager.signals.size, 0);
    assert.equal(f.dialog.buttonLayout.signals.size, 0);
    assert.equal(f.timers.size, 0);
});

test('popup-focus preference switches independently without restarting other behaviors', async () => {
    const f = await behaviorsFixture();
    const controller = new f.WorkspaceBehaviors(f.settings);
    const component = controller._components.find(item => item.key === 'shell-dialog-focus');
    let enabled = 0;
    let disabled = 0;
    component.behavior = {enable() { enabled++; }, disable() { disabled++; }};
    controller.enable();
    assert.equal(enabled, 1);
    const others = controller._components.filter(item => item !== component).map(item => item.running);
    f.settings.set_boolean('shell-dialog-focus', false);
    assert.equal(component.running, false);
    assert.equal(disabled, 1);
    assert.deepEqual(controller._components.filter(item => item !== component).map(item => item.running), others);
    f.settings.set_boolean('shell-dialog-focus', true);
    assert.equal(component.running, true);
    assert.equal(enabled, 2);
    controller.disable();
    assert.equal(disabled, 2);
    assert.equal(f.settings.signals.size, 0);
});
