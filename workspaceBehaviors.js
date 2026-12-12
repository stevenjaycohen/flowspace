// SPDX-License-Identifier: GPL-3.0-only
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {MaximizeWorkspaceBehavior} from './maximizeWorkspace.js';
import {WindowAttentionBell} from './windowAttentionBell.js';
import {DialogFocus} from './dialogFocus.js';

// Independent implementation of the behavior provided by fthx's
// Overview on empty workspace (installed version 2).
// https://github.com/fthx/overview-on-empty-workspace
/**
 * Offer Overview on an empty workspace after any workspace animation releases
 * its stage grab. Each queued check re-reads the active workspace; disable()
 * removes both the idle source and the temporary grab listener.
 */
export class EmptyWorkspaceOverviewBehavior {
    constructor() {
        this._pendingId = 0;
    }

    enable() {
        global.display.connectObject('window-left-monitor', () => this._queueOverview(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            // Selecting a destination inside Overview must not queue another open.
            if (!Main.overview.visible)
                this._queueOverview();
        }, this);
        Main.overview.connectObject('shown', () => this._queueOverview(), this);
    }

    _queueOverview() {
        global.stage.disconnectObject(this);
        if (this._pendingId)
            GLib.source_remove(this._pendingId);

        this._pendingId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._pendingId = 0;
            const workspace = global.workspace_manager.get_active_workspace();
            if (workspace && workspace.list_windows().length === 0) {
                // A workspace animation owns a stage grab. Opening Overview before
                // it finishes can let Overview's adjustment select the old workspace.
                // Overview owns a grab too; it must not block workspace cleanup.
                if (global.stage.is_grabbed && !Main.overview.visible) {
                    global.stage.connectObject('notify::is-grabbed', () => {
                        if (!global.stage.is_grabbed)
                            this._queueOverview();
                    }, this);
                } else {
                    if (!Main.overview.visible)
                        Main.overview.show();
                    const manager = global.workspace_manager;
                    const index = workspace.index();
                    if (Meta.prefs_get_dynamic_workspaces() && index < manager.get_n_workspaces() - 1) {
                        // GNOME preserves both the active workspace and an empty
                        // one after the last occupied workspace. Return to occupied
                        // work so cleanup does not leave two empty workspaces.
                        const occupied = [];
                        for (let i = 0; i < manager.get_n_workspaces(); i++) {
                            const candidate = manager.get_workspace_by_index(i);
                            if (candidate.list_windows().some(win => !win.is_on_all_workspaces()))
                                occupied.push(candidate);
                        }
                        const destination = occupied.find(candidate => candidate.index() > index) ||
                            occupied[occupied.length - 1] || manager.get_workspace_by_index(0);
                        if (destination !== workspace)
                            destination.activate(global.get_current_time());
                    }
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        Main.overview.disconnectObject(this);
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        if (this._pendingId) {
            GLib.source_remove(this._pendingId);
            this._pendingId = 0;
        }
    }
}

/**
 * Own the optional Shell behaviors and sync them with the shared GSettings.
 * Yield overlapping features to their active standalone extensions. Each child
 * cleans up its own handlers; this owner disconnects settings and stops children.
 */
export class WorkspaceBehaviors {
    constructor(settings) {
        this._settings = settings;
        this._components = [
            {
                key: 'maximize-windows-to-workspace',
                uuid: 'MaximizeWindowIntoNewWorkspace@kyleross.com',
                behavior: new MaximizeWorkspaceBehavior(),
                running: false,
            },
            {
                key: 'overview-on-empty-workspace',
                uuid: 'overview-on-empty-workspace@fthx',
                behavior: new EmptyWorkspaceOverviewBehavior(),
                running: false,
            },
            {
                key: 'window-attention-system-bell',
                uuid: 'windowIsReady_Remover@nunofarruca@gmail.com',
                behavior: new WindowAttentionBell(),
                running: false,
            },
            {
                key: 'shell-dialog-focus',
                behavior: new DialogFocus(),
                running: false,
            },
        ];
        this._settingsIds = [];
    }

    enable() {
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._sync();
            }, this);
        }
        for (const {key} of this._components)
            this._settingsIds.push(this._settings.connect(`changed::${key}`, () => this._sync()));

        Main.extensionManager.connectObject('extension-state-changed', (_manager, extension) => {
            if (this._components.some(component => component.uuid === extension.uuid))
                this._sync();
        }, this);
        this._sync();
    }

    _sync() {
        for (const component of this._components) {
            const standalone = component.uuid ? Main.extensionManager.lookup(component.uuid) : null;
            const standaloneActive = standalone &&
                [ExtensionState.ACTIVE, ExtensionState.ACTIVATING].includes(standalone.state);
            const enabled = component.enabled ? component.enabled() : this._settings.get_boolean(component.key);
            const ready = !Main.layoutManager._startingUp;
            const shouldRun = enabled && !standaloneActive && ready;
            if (shouldRun === component.running)
                continue;

            if (shouldRun)
                component.behavior.enable();
            else
                component.behavior.disable();
            component.running = shouldRun;
            console.debug(`Flowspace: ${component.key} ${shouldRun ? 'enabled' : 'disabled'}`);
        }
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
        Main.extensionManager.disconnectObject(this);
        for (const component of this._components) {
            if (component.running)
                component.behavior.disable();
            component.running = false;
        }
    }
}
