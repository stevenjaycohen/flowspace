// SPDX-License-Identifier: GPL-3.0-only
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

/**
 * Repair missing keyboard focus in the topmost Shell dialog, without activating
 * anything or taking focus from an existing control. Shell's modal focus stack
 * and button layout are version-specific; recheck them when porting from GNOME 51.
 */
export class DialogFocus {
    constructor() {
        this._pendingId = 0;
        this._buttonLayout = null;
    }

    enable() {
        global.stage.connectObject('notify::key-focus', () => this._queue(),
            'notify::is-grabbed', () => this._queue(), this);
        Main.layoutManager.connectObject('system-modal-opened', () => this._queue(), this);
        this._queue();
    }

    _queue() {
        if (this._pendingId)
            return;
        // Let the dialog finish building and choosing its own initial focus.
        this._pendingId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pendingId = 0;
            this._repair();
            return GLib.SOURCE_REMOVE;
        });
    }

    _usable(actor) {
        return actor?.mapped && actor.visible && actor.reactive && actor.can_focus;
    }

    _input(actor) {
        return actor instanceof St.Entry ||
            (actor instanceof Clutter.Text && (actor.editable || actor.selectable));
    }

    _passwordInput(actor) {
        if (!actor?.mapped || !actor.visible)
            return null;
        const text = actor instanceof St.Entry ? actor.clutter_text : actor;
        if (actor instanceof St.Entry && (!actor.reactive || !text?.editable))
            return null;
        const password = text instanceof Clutter.Text && text.editable &&
            (actor instanceof St.PasswordEntry || (text.password_char && text.password_char !== '\0'));
        if (password && this._usable(actor))
            return actor;
        for (const child of actor.get_children()) {
            const input = this._passwordInput(child);
            if (input)
                return input;
        }
        return null;
    }

    _repair() {
        const dialog = Main.modalActorFocusStack.at(-1)?.actor;
        const open = dialog instanceof ModalDialog.ModalDialog &&
            [ModalDialog.State.OPENING, ModalDialog.State.OPENED].includes(dialog.state);
        const layout = open ? dialog.buttonLayout : null;
        if (layout !== this._buttonLayout) {
            this._buttonLayout?.disconnectObject(this);
            this._buttonLayout = layout;
            layout?.connectObject('child-added', () => this._queue(),
                'destroy', () => { this._buttonLayout = null; }, this);
        }
        if (!open)
            return;
        for (let focus = global.stage.get_key_focus(); focus && dialog.contains(focus); focus = focus.get_parent()) {
            if (focus.mapped && focus.visible &&
                (this._input(focus) || (focus !== dialog && focus !== dialog.dialogLayout && this._usable(focus))))
                return;
        }
        const password = this._passwordInput(dialog.dialogLayout);
        if (password) {
            password.grab_key_focus();
            return;
        }
        const initial = dialog._initialKeyFocus || dialog.dialogLayout.initialKeyFocus;
        // A password or other input dialog must keep its intended input target.
        if (this._input(initial) && this._usable(initial)) {
            initial.grab_key_focus();
            return;
        }
        const button = layout.get_children().find(actor => actor instanceof St.Button && this._usable(actor));
        button?.grab_key_focus();
    }

    disable() {
        if (this._pendingId) {
            GLib.source_remove(this._pendingId);
            this._pendingId = 0;
        }
        global.stage.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._buttonLayout?.disconnectObject(this);
        this._buttonLayout = null;
    }
}
