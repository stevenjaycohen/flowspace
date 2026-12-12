/* extension.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Meta from 'gi://Meta';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Adapted from Maximize Window Into New Workspace, installed version 5.
// https://github.com/kyledross/gnome-shell-extension-maximize-to-empty-workspace
// This integrated copy is maintained by Flowspace; preserve the GPL notice above.
/**
 * Separate maximized apps and regroup them on restore, respecting monitor mode.
 */
export class MaximizeWorkspaceBehavior {
    constructor() {
        this._resetState();
    }

    _resetState() {
        this._windowidsMaximized = {};
        this._windowidsSizeChange = {};
        this._windowidsPendingOverview = {};
        this._windowidsPendingStability = {};
        this._windowidsPendingMap = {};
    }

    placeOnWorkspace(win) {
        if (Main.layoutManager._startingUp || win.is_on_all_workspaces() ||
            win.skip_taskbar || !win.showing_on_its_workspace() || win.get_transient_for())
            return;
        if (this._windowidsMaximized[win.get_id()])
            return;
        // Defer new placement until the user leaves Overview.
        if (Main.overview.visible) {
            this._windowidsPendingOverview[win.get_id()] = win;
            return;
        }

        const manager = win.get_display().get_workspace_manager();
        const source = win.get_workspace();
        const monitor = win.get_monitor();
        if (source !== manager.get_active_workspace())
            return;
        if (this._mutterSettings.get_boolean('workspaces-only-on-primary') &&
            monitor !== win.get_display().get_primary_monitor())
            return;
        // A window already alone on its monitor needs no separate workspace.
        if (!source.list_windows().some(other => other !== win &&
            !other.is_on_all_workspaces() && other.get_monitor() === monitor))
            return;

        const actor = win.get_compositor_private();
        if (!actor)
            return;
        if (!actor.mapped) {
            const id = win.get_id();
            if (!this._windowidsPendingMap[id]) {
                this._windowidsPendingMap[id] = actor;
                actor.connectObject('notify::mapped', () => {
                    if (!actor.mapped)
                        return;
                    actor.disconnectObject(this);
                    delete this._windowidsPendingMap[id];
                    this.window_manager_map(actor);
                }, 'destroy', () => { delete this._windowidsPendingMap[id]; }, this);
            }
            return;
        }

        let destination = manager.get_workspace_by_index(manager.get_n_workspaces() - 1);
        if (destination === source || destination.list_windows().some(other => !other.is_on_all_workspaces())) {
            // Fixed workspaces stay fixed; only dynamic mode may need a new tail.
            if (!Meta.prefs_get_dynamic_workspaces())
                return;
            destination = manager.append_new_workspace(false, global.get_current_time());
        }
        const focused = win.has_focus();
        this._windowidsMaximized[win.get_id()] = {source, destination};
        win.change_workspace(destination);
        if (focused)
            this._activateWorkspaceWithFocus(destination, win);
    }

    // Return only windows we separated, without recreating removed workspaces.
    backto(win) {
        const placement = this._windowidsMaximized[win.get_id()];
        delete this._windowidsMaximized[win.get_id()];
        if (!placement || win.is_on_all_workspaces() || win.get_workspace() !== placement.destination)
            return;
        if (this._mutterSettings.get_boolean('workspaces-only-on-primary') &&
            win.get_monitor() !== win.get_display().get_primary_monitor())
            return;
        const manager = win.get_display().get_workspace_manager();
        let sourceExists = false;
        for (let i = 0; i < manager.get_n_workspaces(); i++) {
            if (manager.get_workspace_by_index(i) === placement.source) {
                sourceExists = true;
                break;
            }
        }
        if (!sourceExists)
            return;
        const focused = win.has_focus();
        win.change_workspace(placement.source);
        if (focused)
            this._activateWorkspaceWithFocus(placement.source, win);
    }

    _activateWorkspaceWithFocus(workspace, win) {
        const wm = Main.wm;
        if (St.Settings.get().enable_animations ||
            this._mutterSettings.get_boolean('workspaces-only-on-primary') ||
            Main.layoutManager.monitors.length < 2 || typeof wm._shouldAnimate !== 'function') {
            workspace.activate_with_focus(win, global.get_current_time());
            return;
        }

        // GNOME 51's zero-duration multi-monitor switch can destroy animation
        // groups during iteration. Skip that path only for our synchronous
        // activation when the user has already disabled animations.
        const descriptor = Object.getOwnPropertyDescriptor(wm, '_shouldAnimate');
        const original = wm._shouldAnimate;
        let activating = true;
        const guard = function (...args) {
            return activating ? false : original.apply(this, args);
        };
        wm._shouldAnimate = guard;
        try {
            workspace.activate_with_focus(win, global.get_current_time());
        } finally {
            activating = false;
            // Preserve another extension's replacement installed during the call.
            if (wm._shouldAnimate === guard) {
                if (descriptor)
                    Object.defineProperty(wm, '_shouldAnimate', descriptor);
                else
                    delete wm._shouldAnimate;
            }
        }
    }

    window_manager_map(act) {
        const win = act.meta_window;
        if (win.window_type !== Meta.WindowType.NORMAL)
            return;
        const isMaximized = win.maximized_horizontally && win.maximized_vertically;
        if (!isMaximized && !win.is_fullscreen())
            return;
        if (win.is_always_on_all_workspaces())
            return;
        // Filter out transient/hidden windows immediately
        if (win.skip_taskbar || win.get_transient_for())
            return;
        if (Main.layoutManager._startingUp)
            return;
        // Add stability delay to filter out short-lived windows
        if (this._windowidsPendingStability[win.get_id()])
            clearTimeout(this._windowidsPendingStability[win.get_id()]);
        this._windowidsPendingStability[win.get_id()] = setTimeout(() => {
            delete this._windowidsPendingStability[win.get_id()];
            // Verify window is still valid, maximized, visible, and not transient
            if (win && !win.is_always_on_all_workspaces()) {
                const stillMaximized = win.maximized_horizontally && win.maximized_vertically;
                if ((stillMaximized || win.is_fullscreen()) && win.showing_on_its_workspace() && !win.skip_taskbar && !win.get_transient_for())
                    this.placeOnWorkspace(win);
            }
        }, 500);
    }

    window_manager_destroy(act) {
        const win = act.meta_window;
        const id = win.get_id();
        if (this._windowidsPendingStability[id])
            clearTimeout(this._windowidsPendingStability[id]);
        delete this._windowidsPendingStability[id];
        this._windowidsPendingMap[id]?.disconnectObject(this);
        delete this._windowidsPendingMap[id];
        delete this._windowidsPendingOverview[id];
        delete this._windowidsSizeChange[id];
        if (win.window_type !== Meta.WindowType.NORMAL)
            return;
        // Closing is not a restore: leave surviving windows and workspace order
        // alone. GNOME handles navigation after the window closes.
        delete this._windowidsMaximized[id];
    }

    window_manager_size_change(act, change, rectold) {
        const win = act.meta_window;
        if (win.window_type !== Meta.WindowType.NORMAL)
            return;
        if (Main.layoutManager._startingUp)
            return;
        if (win.is_always_on_all_workspaces())
            return;
        if (change === Meta.SizeChange.MAXIMIZE) {
            const isMaximized = win.maximized_horizontally && win.maximized_vertically;
            if (isMaximized)
                this._windowidsSizeChange[win.get_id()] = 'place';
        } else if (change  === Meta.SizeChange.FULLSCREEN) {
            this._windowidsSizeChange[win.get_id()] = 'place';
        } else if (change === Meta.SizeChange.UNMAXIMIZE) {
            // do nothing if it was only partially maximized
            const rectmax = win.get_work_area_for_monitor(win.get_monitor());
            if (rectmax.equal(rectold))
                this._windowidsSizeChange[win.get_id()] = 'back';
        } else if (change === Meta.SizeChange.UNFULLSCREEN) {
            const isMaximized = win.maximized_horizontally && win.maximized_vertically;
            if (!isMaximized)
                this._windowidsSizeChange[win.get_id()] = 'back';
        }
    }

    window_manager_size_changed(act) {
        const win = act.meta_window;
        const id = win.get_id();
        const action = this._windowidsSizeChange[id];
        delete this._windowidsSizeChange[id];
        if (!action)
            return;
        if (this._windowidsPendingStability[id]) {
            // Keep delayed placement, but never discard a restore request.
            if (action === 'place')
                return;
            clearTimeout(this._windowidsPendingStability[id]);
        }
        // Let Mutter finish its resize signal before changing workspace or focus.
        this._windowidsPendingStability[id] = setTimeout(() => {
            delete this._windowidsPendingStability[id];
            const separated = win.is_fullscreen() || (win.maximized_horizontally && win.maximized_vertically);
            if (action === 'place' && separated)
                this.placeOnWorkspace(win);
            else if (action === 'back' && !separated)
                this.backto(win);
        }, 0);
    }

    enable() {
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        // Listen for overview hidden to process pending windows
        Main.overview.connectObject('hidden', () => {
            for (const winId in this._windowidsPendingOverview) {
                const win = this._windowidsPendingOverview[winId];
                if (win && !win.is_always_on_all_workspaces()) {
                    const isMaximized = win.maximized_horizontally && win.maximized_vertically;
                    // Filter out transient/hidden windows
                    if ((isMaximized || win.is_fullscreen()) && win.showing_on_its_workspace() && !win.skip_taskbar && !win.get_transient_for())
                        this.placeOnWorkspace(win);
                }
            }
            // Clear the pending list
            for (const winId in this._windowidsPendingOverview)
                delete this._windowidsPendingOverview[winId];
        }, this);
        // Trigger new window with maximize size and if the window is maximized
        global.window_manager.connectObject(
            'size-changed', (_, act) => {
                this.window_manager_size_changed(act);
            },
            'map', (_, act) => {
                this.window_manager_map(act);
            },
            'destroy', (_, act) => {
                this.window_manager_destroy(act);
            },
            'size-change', (_, act, change, rectold) => {
                this.window_manager_size_change(act, change, rectold);
            },
            this
        );
    }

    disable() {
        for (const actor of Object.values(this._windowidsPendingMap))
            actor.disconnectObject(this);
        // Clear any pending stability timeouts
        for (const winId in this._windowidsPendingStability) {
            clearTimeout(this._windowidsPendingStability[winId]);
            delete this._windowidsPendingStability[winId];
        }

        Main.overview.disconnectObject(this);
        global.window_manager.disconnectObject(this);

        this._resetState();
        this._mutterSettings = null;
    }
}
