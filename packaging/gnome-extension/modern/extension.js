// GNOME Shell on Wayland gives other programs no way to ask which window has focus.

import Gio from 'gi://Gio';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const INTERFACE = `
<node>
  <interface name="dev.obayy.Kairos.Focus1">
    <method name="Get">
      <arg type="u" direction="out" name="pid"/>
      <arg type="s" direction="out" name="wm_class"/>
      <arg type="s" direction="out" name="title"/>
    </method>
    <method name="GetWindow">
      <arg type="u" direction="out" name="pid"/>
      <arg type="s" direction="out" name="wm_class"/>
      <arg type="s" direction="out" name="title"/>
      <arg type="t" direction="out" name="window"/>
    </method>
    <method name="GetPointer">
      <arg type="t" direction="in" name="window"/>
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="token"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="d" direction="out" name="x"/>
      <arg type="d" direction="out" name="y"/>
      <arg type="d" direction="out" name="w"/>
      <arg type="d" direction="out" name="h"/>
      <arg type="b" direction="out" name="down"/>
    </method>
    <method name="CaptureWindow">
      <arg type="t" direction="in" name="window"/>
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="token"/>
      <arg type="h" direction="in" name="fd"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <signal name="Changed"/>
  </interface>
</node>`;

export default class KairosFocus extends Extension {
    enable() {
        this._window = null;
        this._titleId = 0;
        this._capture = null;
        this._capturePromise = null;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, '/dev/obayy/Kairos');
        this._focusId = global.display.connect('notify::focus-window', () => this._focusChanged());
        this._focusChanged();
    }

    disable() {
        if (this._focusId) {
            global.display.disconnect(this._focusId);
            this._focusId = 0;
        }
        this._unwatchTitle();
        if (this._capture) {
            try {
                this._capture.destroy();
            } catch {}
            this._capture = null;
        }
        this._capturePromise = null;
        if (this._dbus) {
            this._dbus.unexport();
            this._dbus = null;
        }
    }

    Get() {
        const w = global.display.focus_window;
        if (!w)
            return [0, '', ''];
        return [Math.max(w.get_pid(), 0), w.get_wm_class() ?? '', w.get_title() ?? ''];
    }

    // One terminal process can draw several windows, so the daemon needs to know when the window changes too.
    GetWindow() {
        const w = global.display.focus_window;
        if (!w)
            return [0, '', '', 0];
        const [pid, wmClass, title] = this.Get();
        return [pid, wmClass, title, w.get_id()];
    }

    async _loadCapture() {
        if (this._capture)
            return this._capture;
        if (!this._capturePromise) {
            this._capturePromise = import('./capture.js')
                .then(mod => {
                    if (!this._dbus)
                        return null;
                    this._capture = new mod.WindowCapture();
                    return this._capture;
                })
                .catch(e => {
                    this._capturePromise = null;
                    throw e;
                });
        }
        return this._capturePromise;
    }

    async GetPointerAsync(params, invocation) {
        try {
            const cap = await this._loadCapture();
            if (!cap) {
                invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', 'extension disabled');
                return;
            }
            await cap.getPointer(params, invocation);
        } catch (e) {
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message ?? e}`);
        }
    }

    async CaptureWindowAsync(params, invocation, fdList) {
        try {
            const cap = await this._loadCapture();
            if (!cap) {
                invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', 'extension disabled');
                return;
            }
            await cap.captureWindow(params, invocation, fdList);
        } catch (e) {
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message ?? e}`);
        }
    }

    _focusChanged() {
        this._unwatchTitle();
        const w = global.display.focus_window;
        if (w) {
            this._window = w;
            this._titleId = w.connect('notify::title', () => this._dbus.emit_signal('Changed', null));
        }
        this._dbus.emit_signal('Changed', null);
    }

    _unwatchTitle() {
        if (this._window && this._titleId)
            this._window.disconnect(this._titleId);
        this._window = null;
        this._titleId = 0;
    }
}
