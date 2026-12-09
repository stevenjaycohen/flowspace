// SPDX-License-Identifier: GPL-3.0-only
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class FlowspacePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Flowspace', icon_name: 'preferences-system-windows-symbolic'});
        const group = new Adw.PreferencesGroup({title: 'Smoother workflows'});
        page.add(group);
        window.add(page);
        for (const [key, title, subtitle] of [
            ['maximize-windows-to-workspace', 'Move maximized and fullscreen windows to workspaces',
                'Restore a window to bring it back together with your other work.'],
            ['overview-on-empty-workspace', 'Show Overview on empty workspaces',
                'Choose your next application when a workspace is empty.'],
            ['window-attention-system-bell', 'Use system bell for “Window is ready” alerts',
                'Keep the notification in the notification list. When sound is disabled, keep the normal banner.'],
            ['shell-dialog-focus', 'Restore keyboard focus in Shell popups',
                'Focus an available password field, otherwise the first enabled button, when a popup has no usable focus. Leave existing focus alone.'],
        ]) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        }
    }
}
