# Flowspace validation — 2026-12-03

## Minimal GNOME behavior — 2026-12-11

Placement now moves only the qualifying window to an empty final workspace,
using GNOME's workspace move/focus APIs when the window has focus. Other windows
and workspace order are preserved. Restore returns that window to its recorded
source only if the source still exists and the window has not been manually
moved elsewhere. A background window never takes focus. Fixed workspaces do not
grow, and a window already alone on its monitor stays in place.

Removed placement on minimize/unminimize, startup-window replay, and automatic
workspace navigation from empty-workspace Overview. GNOME owns workspace
selection and removal, including keeping the active empty workspace. The bell
and dialog-focus implementations and preference defaults are unchanged.

Verification performed:

- `node --experimental-vm-modules tests/behaviors.test.cjs`: 69/69 model tests passed.
  Coverage includes workspace identity/order, unrelated windows, original and
  removed sources, manual moves, fixed/dynamic modes, both monitor modes,
  background focus, startup, resize deferral/cancellation, minimize/unminimize,
  closing, and deliberate Overview selection. Existing bell, dialog-focus,
  preference and lifecycle checks remain covered. Animation guard tests cover
  its monitor/animation conditions, exact method restoration, activation errors,
  inherited methods, and preservation of reentrant extension replacements.
- Native GNOME Shell 51.0 / Mutter 51.0 behavior-module checks passed using the
  installed `gnome-shell-test-tool` in a disposable headless session, with a
  private D-Bus session, separate XDG settings/runtime directories, and two
  virtual monitors (1280x720 and 1024x768). Only helper test windows were created.
  Four fresh sessions covered animations enabled/disabled and primary-only/
  all-monitor workspace modes. All four combinations passed
  maximize placement, focus, source restoration, fullscreen/restore, monitor
  handling, minimize/unminimize, new maximized windows, close while Overview is
  open, and dismissal without reopening. Workspace identity/order and unrelated
  window placement were checked. Closing used `Meta.Window.delete()` while in
  Overview, rather than a simulated pointer click on its close button.
- Native testing used temporary automation scripts importing the maintained
  behavior modules. It did not restart or modify the user's live session.
  Reexamination found two plugin defects: moving an unmapped window before
  native focus settled, and discarding restore requests behind a pending map
  timer. Placement now waits for actor mapping, and restore cancels the pending
  placement timer. Mapping listeners are removed on close/disable. The revised
  native test establishes focus before placement instead of masking early
  relocation with a later activation. All four final native runs exited 0,
  reported `FLOWSPACE_NATIVE_ALL_PASS`, and had no GJS or Mutter runtime errors.
  The original GNOME animation method and its property ownership were checked
  after each run.

Earlier all-monitor runs with animations disabled emitted disposed-object errors
from GNOME's `workspaceAnimation.js`. A separate run without Flowspace, using
only GNOME's public workspace move/focus APIs, reproduced those errors. Source
inspection found the primary monitor's zero-duration completion could destroy
the remaining monitor groups before iteration finished. Official source checked:
[workspaceAnimation.js](https://github.com/GNOME/gnome-shell/blob/main/js/ui/workspaceAnimation.js).

The explicitly approved guard temporarily overrides `Main.wm._shouldAnimate`
only during Flowspace's synchronous activation, with animations already disabled,
all-monitor workspaces, and multiple monitors. It restores the exact prior
property in `finally`, including on errors, and preserves reentrant extension
replacements. This avoids the errors for Flowspace's moves without removing a
feature, changing settings, patching GNOME files, or intercepting ordinary
workspace switches. This private method must be rechecked on Shell upgrades.

The isolated Shell emitted missing-background-image, unavailable session
service/portal, helper-window ping, and service-shutdown warnings. These did not
prevent the final checks from passing.
Fixed-workspace edge cases, removed origins and manual moves were model-tested;
physical-monitor hotplug, application-specific behavior,
and the complete installed extension in an interactive session remain manual
checks. Native bell sound and dialog interactions were not retested because
their implementations are unchanged.

## Global Shell popup focus fallback — 2026-12-03

Added the independently switchable `shell-dialog-focus` fallback, enabled by
default. It repairs missing keyboard focus in the topmost Shell popup dialog,
preserves existing controls and text entry, and focuses the first usable button
without activating it. There is no shutdown-specific logic.

Verification performed:

- `node --experimental-vm-modules tests/behaviors.test.cjs`: 32/32 model tests passed.
  Added cases cover missing/container focus, existing button and input focus,
  designated inputs, disabled/hidden/unmapped buttons, nested dialogs, unrelated
  grabs, delayed button creation, lost focus, closure before repair, cleanup and
  independent preference toggling. Existing behavior assertions remain covered.
- Strict schema validation, JavaScript syntax checks and ZIP/source matching passed.
- The new runtime module and four-key schema are included in the ten-file archive;
  compiled caches, tests and build tools are excluded.

These are model and packaging checks. No native GNOME reproduction of the user's
Overview-versus-shortcut example was performed, and no claim is made that a Debian
package-version mismatch caused it. In normal use, check that popup dialogs with
lost focus receive their first available button, working focus and text input are
unchanged, and switching the option off removes the fallback.

Installed the rebuilt ZIP and verified all ten installed files against the
archive, including the new module and schema cache. GNOME reported Enabled: Yes /
State: ACTIVE; enabled states were unchanged. New runtime code loads in the next
Shell session. This is an installation check, not a native popup-focus test.

Forked locally from Deskspace commit `7bf3d781`, preserving its Git history.
The parent Deskspace checkout and installed extension were not modified.

Commands run:

```bash
python3 -B build.py
node --experimental-vm-modules tests/behaviors.test.cjs
git diff --check
```

Results:

- ZIP build passed, including strict GSettings XML validation.
- 20/20 model tests passed. Coverage includes maximize/restore in both monitor
  workspace modes, Files following ordinary application rules, fullscreen/restore,
  startup deferral, cancellation of delayed work, independent preference toggles,
  standalone-extension precedence, empty-workspace Overview and stage grabs,
  attention notification preservation, sound failure fallback, and preferences
  construction with exactly three switches.
- Node syntax checks passed for five runtime JavaScript modules and the model
  suite; Python AST parsing passed for the builder.
- ZIP inspection passed: nine files, correct Flowspace UUID and schema, exactly
  three boolean settings, all archive contents matching source. No application,
  desktop descriptor, compiled schema cache, tests or build tools are included.
- `git diff --check` passed. Flowspace was subsequently installed locally and
  saved and pushed as Deskspace's `flowspace` branch.

The model harness was extracted from Deskspace's existing tests. Desktop-specific
fixtures and assertions were removed; the retained behavior tests execute the
actual Flowspace modules. The bell fallback tests intentionally emit warnings.
Node also reports its experimental VM-module warning.

No native GNOME session tests were run for Flowspace. Before release, check the
actual GNOME 51 preferences dialog, maximize/fullscreen/restore with both monitor
workspace configurations, empty-workspace transitions, audible notifications,
and disable/re-enable. Verify normal login and real monitor changes separately.
Do not enable Deskspace and Flowspace together: their workspace behaviors overlap.

## Submission metadata correction — 2026-12-03

The official GNOME extension anatomy documentation requires a project URL for
extensions.gnome.org submissions. Added the Flowspace branch URL to metadata:
`https://github.com/stevenjaycohen/deskspace/tree/flowspace`.

Rebuilt the ZIP with `python3 -B build.py`; strict schema validation passed.
Inspection of the actual archive confirmed all required metadata, correct schema
identity and path, nine files matching source, ZIP integrity, and no compiled
schema cache, tests or build tools. All 20 model tests passed again, as did
`git diff --check`. Installed the corrected ZIP without changing enabled states
and verified every installed payload file matched it. No native GNOME session
verification or extensions.gnome.org submission was performed.

References consulted with permission:
- https://gjs.guide/extensions/overview/anatomy.html#url
- https://gjs.guide/extensions/review-guidelines/review-guidelines.html

## Main-project transition — 2026-12-03

Flowspace replaces Deskspace in the existing `/home/steven/Projects/deskspace`
working folder. The folder was not renamed or moved. The Flowspace UUID and
schema remain unchanged, preserving its existing settings. The project URL is
now `https://github.com/stevenjaycohen/flowspace`.

The working tree uses standalone Flowspace from commit `e33dd269`; the abandoned
DING/Deskspace integration prototype is excluded. Earlier Deskspace code remains
in Git history, and the nested local Flowspace clone is preserved. Existing
mounted test runtimes are left untouched.

The project has five runtime JavaScript modules, three settings, and one ZIP.
Deskspace's desktop application, packaging tools and runtime modules are removed
from the main working tree. No installed extension or user setting was changed
by this transition.

After the transition, all 20 model tests passed. JavaScript syntax checks passed
for the five runtime modules and model suite; the builder passed Python AST
parsing. The actual nine-file ZIP passed integrity, source-match, project URL,
schema identity/path and three-setting checks, with no desktop application,
compiled schema cache or developer tools included. `git diff --check` passed.
Runtime modules and schema match the previously saved standalone Flowspace
branch exactly. Native GNOME testing remains outstanding.

## Main-project delivery — 2026-12-03

Rebuilt the release ZIP after the complete README rewrite and addition of the
preferences screenshot to the repository. All 20 model tests passed again.
JavaScript/Python syntax checks and `git diff --check` passed. Archive inspection
confirmed required metadata, the new project URL, matching schema identity/path,
three settings, all nine readable payload files, source equality and ZIP integrity.
The ZIP excludes compiled caches, binary executables, tests and developer tools;
the README screenshot remains a repository documentation asset.

Installed the rebuilt ZIP without changing enabled states. Every installed payload
file matched the archive, and the installation's compiled schema was present.
The live Shell reported Flowspace Enabled: Yes / State: ACTIVE. Its cached URL
still showed the earlier branch URL; the installed metadata has the new repository
URL. This was an installation/status check, not a native functionality test.
The local working folder remains `/home/steven/Projects/deskspace`.
