# Contributing to Flowspace

Flowspace contains four optional Shell behaviors. Keep changes focused on those
behaviors and preserve GNOME's ownership of normal workspace navigation.

## Layout

- `extension.js` owns each enable cycle.
- `workspaceBehaviors.js` manages preferences, empty-workspace Overview, and
  handoff to active standalone extensions.
- `maximizeWorkspace.js` handles maximize/fullscreen separation and restoration.
- `windowAttentionBell.js` handles attention alerts without removing notifications.
- `dialogFocus.js` provides the general Shell dialog keyboard-focus fallback.
- `prefs.js` provides the four independent switches.

GTK/libadwaita imports belong only in preferences. The extension runs no subprocess
and has no DING or Deskspace runtime dependency. It targets GNOME Shell 51; the
attention-source adapter, dialog-focus fallback, and workspace animation guard
use Shell internals that need checking on upgrades.

## Workspace behavior boundaries

Move only a qualifying maximized/fullscreen window to an empty final workspace;
never reorder workspaces or relocate unrelated windows. Record its source and
destination. Restore it only if the source still exists and the window is still
on the recorded destination. Preserve manual moves and existing focus. Respect
the primary-monitor setting and create a workspace only in dynamic mode.

Do not replay startup windows or rearrange windows on minimize, unminimize, or
close. Empty-workspace handling may open Overview after a workspace animation
releases its grab, but must leave selection and workspace removal to GNOME.
Opening or closing Overview must not introduce automatic workspace navigation.

GNOME 51 can dispose animation groups while iterating monitors when a workspace
switch has zero duration. The approved compatibility guard temporarily replaces
`Main.wm._shouldAnimate` only around Flowspace's synchronous workspace activation,
only when animations are already disabled, workspaces span all monitors, and
more than one monitor exists. Restore the exact prior property in `finally`;
preserve a reentrant extension replacement and stop suppressing animations after
the call. Never change GNOME settings or intercept ordinary workspace switches.

## Build

```bash
python3 -B build.py
```

The builder requires Python 3 and `glib-compile-schemas`. It validates the schema
and creates `flowspace@stevenjaycohen.com.zip` from an explicit list of ten files.
The upload includes the schema XML, README and license. Tests, build tools, and
compiled schema caches are excluded. No Meson or translation build is required.

## Test

With Node available:

```bash
node --experimental-vm-modules tests/behaviors.test.cjs
```

These model tests execute the actual JavaScript modules with Shell substitutes.
They do not establish native GNOME behavior. See [tests/VALIDATION.md](tests/VALIDATION.md)
for actual results and remaining interactive checks.

Before release, check preferences, maximize/fullscreen/restore in both monitor
workspace modes, empty-workspace Overview, notification preservation and sound,
dialog button/input focus, and resource cleanup on disable/re-enable. Use a disposable GNOME session for
native tests and avoid changing a user's live settings.

## History

Flowspace replaces Deskspace as the main project. Earlier Deskspace source remains
in Git history. Do not restore its desktop application, Files integration, or
cross-extension desktop hooks as part of routine workflow fixes.

## Popup focus fallback

The `shell-dialog-focus` setting defaults to true and controls the fallback
independently of workspace and notification behavior. It observes Shell modal
and focus changes, waits for the dialog's own setup, and repairs missing focus
in the topmost Shell popup dialog. It prefers the first mapped, visible, enabled,
editable password field, then respects designated input fields, and otherwise
chooses the first available button. Password fields inside hidden or unmapped
containers are skipped. Existing controls and text input retain focus. It never
activates a button or modifies application dialogs.

The adapter reads GNOME 51's `Main.modalActorFocusStack`, `ModalDialog` state and
button layout. No shutdown-specific hook, timer or confirmation is added.
Disable removes the pending idle source and all stage, layout and button signals.
