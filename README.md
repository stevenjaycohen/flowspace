# Flowspace

**Less friction. More flow. Still GNOME.**

GNOME already gives you windows, workspaces, Activities Overview, and notifications. Flowspace keeps that familiar desktop and makes four small adjustments to help you stay with what you're doing, move naturally to what comes next, and notice when something needs your attention.

No new desktop to learn. No extra navigation interface. Just four optional changes to the GNOME workflow you already use.

## Four ways to keep your flow

### Make room to focus

Maximize a window or make it fullscreen, and Flowspace can move it to the empty workspace at the end. Other windows and workspace order stay in place. Restore the window to return it to its original workspace, if that workspace still exists.

This works with Files (Nautilus) as well as other applications, and respects GNOME's setting for workspaces on the primary monitor or on all monitors.

A window already alone on its monitor stays where it is. Flowspace follows a moved window only if it already has keyboard focus. With fixed workspaces, it uses an empty final workspace without creating another one. Existing session windows, minimizing, unminimizing, and closing retain GNOME's normal behavior.

### Move naturally to your next task

When you arrive at an empty workspace, or the last window leaves one, Flowspace opens **Activities Overview**. You can choose another window or launch something new instead of stopping at an empty workspace.

Flowspace doesn't choose your next task for you; it brings up GNOME's own way of choosing.

GNOME keeps control of the selected workspace and removal of empty workspaces. Flowspace does not force an empty desktop to collapse or change your selection while Overview is open.

### Know when a window needs you—without losing your place

A **“Window is ready”** banner can pull your eyes away from what you're doing. Flowspace can use the **system bell** instead: you hear that something needs attention, but no banner interrupts your view.

The notification stays in GNOME's notification list, so you can return to it when you're ready. If the system bell or the application's notification sounds are disabled, the normal banner remains.

### Keep your hands on the keyboard

If a GNOME Shell popup dialog opens without usable keyboard focus, Flowspace prefers an available password field, respects other designated input fields, and otherwise focuses its first enabled, visible button. Existing button and text-entry focus is left alone. The fallback never presses a button for you.

Turn **Restore keyboard focus in Shell popups** on or off in preferences.

## Install Flowspace

Flowspace currently supports **GNOME Shell 51**. It isn't listed on GNOME Extensions yet, but the ready-made ZIP can be installed directly.

1. **[Download Flowspace](https://github.com/stevenjaycohen/flowspace/raw/refs/heads/master/flowspace%40stevenjaycohen.com.zip)** and save the ZIP in your **Downloads** folder.
2. Open a terminal and run:

   ```bash
   gnome-extensions install --force "$HOME/Downloads/flowspace@stevenjaycohen.com.zip"
   ```

3. **Log out and back in**, then open the **Extensions** app and enable **Flowspace**.

That's it. There's nothing to compile, and you don't need to install the individual extensions credited below.

**Updating:** Download the current ZIP and run the same command, then log out and back in to load the new version. Flowspace can stay enabled while you install the update.

## Make it yours

![Flowspace preferences showing the original three switches](docs/preferences.png)

The popup-focus fallback adds a fourth switch below these options.

Open **Flowspace's preferences** in the Extensions app. All four options are enabled by default and can be switched off independently.

| Setting | Effect |
| --- | --- |
| **Move maximized and fullscreen windows to workspaces** | Separate a window when you maximize it; regroup it when you restore it. |
| **Show Overview on empty workspaces** | Show GNOME's Activities Overview when a workspace becomes empty. |
| **Use system bell for “Window is ready” alerts** | Hear the attention cue instead of seeing a banner, while keeping the notification. |
| **Restore keyboard focus in Shell popups** | Prefer an available password field, otherwise the first available button, if a popup has no usable keyboard focus. |

Flowspace also avoids doubling up: if a corresponding standalone extension is active, it lets that extension handle the same behavior.

## Credits

Flowspace combines ideas from three GNOME extensions:

- **[Maximize Window Into New Workspace](https://github.com/kyledross/gnome-shell-extension-maximize-to-empty-workspace)** by **Kyle Ross (kyledross)**. Flowspace adapts its window-placement code and preserves the original GPL-2.0-or-later notice.
- **[Overview on empty workspace](https://github.com/fthx/overview-on-empty-workspace)** by **fthx**. Flowspace independently implements this behavior.
- **Window Is Ready – Notification Remover** by **nunofarruca**. Flowspace independently implements the attention cue while preserving GNOME's notification.

Flowspace evolved from an unreleased Deskspace prototype that used **Desktop Icons NG (DING)** by **Sergio Costas**, based on earlier work by **Carlos Soriano**. The prototype's history remains in Git; Flowspace does not include its desktop-icon code.

## Contributing and license

For building from source and development details, see [CONTRIBUTING.md](CONTRIBUTING.md). Test results and remaining native GNOME checks are documented in [tests/VALIDATION.md](tests/VALIDATION.md).

Flowspace is distributed under **GPL-3.0-only**. The adapted maximize module retains its **GPL-2.0-or-later** notice. See [COPYING](COPYING) and the source notices.
