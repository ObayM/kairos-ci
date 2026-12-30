// GNOME Shell on Wayland gives other programs no way to ask which window has focus.

const {Clutter, Cogl, Gio, GLib, Shell} = imports.gi;

const MAX_W = 960;
const BUTTON_MASK =
    Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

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

function sameToken(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64)
        return false;
    let diff = 0;
    for (let i = 0; i < 64; i++)
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

function isKairosd(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        if (Gio.File.new_for_path(`/proc/${pid}/root/.flatpak-info`).query_exists(null))
            return false;
        const info = Gio.File.new_for_path(`/proc/${pid}/exe`).query_info(
            'standard::symlink-target',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
        let target = info.get_symlink_target() || '';
        if (target.endsWith(' (deleted)'))
            target = target.slice(0, -' (deleted)'.length);
        return GLib.path_get_basename(target) === 'kairosd';
    } catch {
        return false;
    }
}

function senderPid(sender) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'GetConnectionUnixProcessID',
            new GLib.Variant('(s)', [sender]),
            new GLib.VariantType('(u)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (conn, res) => {
                try {
                    const [pid] = conn.call_finish(res).deepUnpack();
                    resolve(pid);
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

function compositeToStream(texture, stream) {
    return new Promise((resolve, reject) => {
        Shell.Screenshot.composite_to_stream(
            texture,
            0, 0, -1, -1,
            1.0,
            null, 0, 0, 1.0,
            stream,
            (_src, res) => {
                try {
                    Shell.Screenshot.composite_to_stream_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

function screenshotWindow(stream) {
    return new Promise((resolve, reject) => {
        const shooter = new Shell.Screenshot();
        shooter.screenshot_window(false, false, stream, (src, res) => {
            try {
                src.screenshot_window_finish(res);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
}

class KairosFocus {
    enable() {
        this._window = null;
        this._titleId = 0;
        this._capturing = false;
        this._uid = new Gio.Credentials().get_unix_user();
        this._gatePath = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'kairos', 'frames-capture']);
        this._verified = null;
        this._ownerSubId = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                const [name, , newOwner] = params.deepUnpack();
                if (this._verified && name === this._verified.sender && !newOwner)
                    this._verified = null;
            }
        );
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
        if (this._ownerSubId) {
            Gio.DBus.session.signal_unsubscribe(this._ownerSubId);
            this._ownerSubId = 0;
        }
        this._unwatchTitle();
        if (this._dbus) {
            this._dbus.unexport();
            this._dbus = null;
        }
        this._verified = null;
        this._capturing = false;
    }

    Get() {
        const w = global.display.focus_window;
        if (!w)
            return [0, '', ''];
        return [Math.max(w.get_pid(), 0), w.get_wm_class() || '', w.get_title() || ''];
    }

    // One terminal process can draw several windows, so the daemon needs to know when the window changes too.
    GetWindow() {
        const w = global.display.focus_window;
        if (!w)
            return [0, '', '', 0];
        const [pid, wmClass, title] = this.Get();
        return [pid, wmClass, title, w.get_id()];
    }

    async GetPointerAsync(params, invocation) {
        const [windowId, pid, token] = params;
        try {
            if (!await this._authorize(invocation.get_sender(), token, true)) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'frames capture is off or caller is not kairosd');
                return;
            }
            const w = this._focusedMatch(windowId, pid);
            if (!w) {
                invocation.return_value(new GLib.Variant('(bddddb)', [false, 0, 0, 0, 0, false]));
                return;
            }
            const rect = this._clientRect(w);
            if (rect.width <= 0 || rect.height <= 0) {
                invocation.return_value(new GLib.Variant('(bddddb)', [false, 0, 0, 0, 0, false]));
                return;
            }
            const [px, py, mods] = global.get_pointer();
            const down = (mods & BUTTON_MASK) !== 0;
            invocation.return_value(new GLib.Variant('(bddddb)', [true, px - rect.x, py - rect.y, rect.width, rect.height, down]));
        } catch (e) {
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message || e}`);
        }
    }

    async CaptureWindowAsync(params, invocation, fdList) {
        const [windowId, pid, token, fdIndex] = params;
        let stream = null;
        try {
            if (!await this._authorize(invocation.get_sender(), token, false)) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'frames capture is off or caller is not kairosd');
                return;
            }
            if (this._capturing || !fdList) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const w = this._focusedMatch(windowId, pid);
            if (!w) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const actor = w.get_compositor_private();
            if (!actor || actor.is_destroyed()) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const rect = this._clientRect(w);
            if (rect.width <= 0 || rect.height <= 0) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const fd = fdList.get(fdIndex);
            stream = new Gio.UnixOutputStream({fd, close_fd: true});
            this._capturing = true;
            if (typeof actor.paint_to_content === 'function' && typeof Shell.Screenshot.composite_to_stream === 'function') {
                const content = actor.paint_to_content(rect);
                const rawTexture = content && content.get_texture ? content.get_texture() : null;
                if (!rawTexture || rawTexture.get_width() <= 0 || rawTexture.get_height() <= 0) {
                    stream.close(null);
                    stream = null;
                    invocation.return_value(new GLib.Variant('(b)', [false]));
                    return;
                }
                const texture = this._downscale(rawTexture);
                await compositeToStream(texture, stream);
            } else {
                await screenshotWindow(stream);
            }
            stream.close(null);
            stream = null;
            invocation.return_value(new GLib.Variant('(b)', [true]));
        } catch (e) {
            if (stream) {
                try {
                    stream.close(null);
                } catch {}
            }
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message || e}`);
        } finally {
            this._capturing = false;
        }
    }

    _focusedMatch(windowId, pid) {
        const w = global.display.focus_window;
        if (!w || w.get_id() !== windowId)
            return null;
        if (pid !== 0 && Math.max(w.get_pid(), 0) !== pid)
            return null;
        return w;
    }

    _clientRect(w) {
        const frame = w.get_frame_rect();
        if (typeof w.frame_rect_to_client_rect === 'function')
            return w.frame_rect_to_client_rect(frame);
        return frame;
    }

    _downscale(texture) {
        const w = texture.get_width();
        const h = texture.get_height();
        if (w <= MAX_W)
            return texture;
        const f = Math.ceil(w / MAX_W);
        const tw = Math.floor(w / f);
        const th = Math.floor(h / f);
        if (tw < 1 || th < 1)
            return texture;
        try {
            const ctx = texture.get_context();
            const dst = Cogl.Texture2D.new_with_size(ctx, tw, th);
            const fb = Cogl.Offscreen.new_with_texture(dst);
            if (!fb.allocate())
                return texture;
            const pipeline = Cogl.Pipeline.new(ctx);
            pipeline.set_layer_texture(0, texture);
            pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            fb.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
            fb.orthographic(0, 0, tw, th, -1, 1);
            fb.draw_textured_rectangle(pipeline, 0, 0, tw, th, 0, 0, 1, 1);
            fb.flush();
            return dst;
        } catch {
            return texture;
        }
    }

    _readGate() {
        try {
            const file = Gio.File.new_for_path(this._gatePath);
            const info = file.query_info(
                'standard::type,standard::is-symlink,standard::size,unix::uid',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
                return null;
            if (info.get_attribute_uint32('unix::uid') !== this._uid || info.get_size() > 256)
                return null;
            const [ok, bytes] = file.load_contents(null);
            if (!ok)
                return null;
            const text = typeof TextDecoder !== 'undefined'
                ? new TextDecoder().decode(bytes)
                : imports.byteArray.toString(bytes);
            const lines = text.trim().split('\n');
            if (lines.length < 2)
                return null;
            const pid = Number(lines[0]);
            const token = lines[1].trim();
            if (!Number.isInteger(pid) || pid <= 0 || token.length !== 64)
                return null;
            return {pid, token};
        } catch {
            return null;
        }
    }

    async _authorize(sender, token, allowCache) {
        const gate = this._readGate();
        if (!gate || !sameToken(token, gate.token)) {
            this._verified = null;
            return false;
        }
        if (allowCache && this._verified &&
            this._verified.sender === sender &&
            this._verified.pid === gate.pid &&
            sameToken(this._verified.token, gate.token))
            return true;
        const callerPid = await senderPid(sender);
        if (callerPid !== gate.pid || !isKairosd(callerPid))
            return false;
        this._verified = {sender, pid: callerPid, token: gate.token};
        return true;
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

function init() {
    return new KairosFocus();
}
