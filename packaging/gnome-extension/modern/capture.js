import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const MAX_W = 960;
const BUTTON_MASK =
    Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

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
        let target = info.get_symlink_target() ?? '';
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

export class WindowCapture {
    constructor() {
        this._capturing = false;
        this._destroyed = false;
        this._cogl = undefined;
        this._unixOutStream = undefined;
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
    }

    destroy() {
        this._destroyed = true;
        if (this._ownerSubId) {
            Gio.DBus.session.signal_unsubscribe(this._ownerSubId);
            this._ownerSubId = 0;
        }
        this._verified = null;
        this._cogl = undefined;
        this._unixOutStream = undefined;
    }

    async getPointer(params, invocation) {
        const [windowId, pid, token] = params;
        try {
            if (!await this._authorize(invocation.get_sender(), token, true)) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'frames capture is off or caller is not kairosd');
                return;
            }
            if (this._destroyed) {
                invocation.return_value(new GLib.Variant('(bddddb)', [false, 0, 0, 0, 0, false]));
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
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message ?? e}`);
        }
    }

    async captureWindow(params, invocation, fdList) {
        const [windowId, pid, token, fdIndex] = params;
        let ownsCapture = false;
        let stream = null;
        try {
            if (!await this._authorize(invocation.get_sender(), token, false)) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'frames capture is off or caller is not kairosd');
                return;
            }
            if (this._destroyed || !fdList || this._capturing) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            this._capturing = true;
            ownsCapture = true;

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
            if (typeof actor.paint_to_content !== 'function' || typeof Shell.Screenshot.composite_to_stream !== 'function') {
                invocation.return_dbus_error('dev.obayy.Kairos.Error.Unsupported', 'frames capture is not supported on this GNOME version');
                return;
            }
            const rect = this._clientRect(w);
            if (rect.width <= 0 || rect.height <= 0) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const content = actor.paint_to_content(rect);
            const rawTexture = content?.get_texture?.();
            if (!rawTexture || rawTexture.get_width() <= 0 || rawTexture.get_height() <= 0) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const texture = await this._downscale(rawTexture);
            const UnixOutputStream = await this._unixOutputStreamClass();
            if (this._destroyed) {
                invocation.return_value(new GLib.Variant('(b)', [false]));
                return;
            }
            const fd = fdList.get(fdIndex);
            stream = new UnixOutputStream({fd, close_fd: true});
            await compositeToStream(texture, stream);
            stream.close(null);
            stream = null;
            invocation.return_value(new GLib.Variant('(b)', [true]));
        } catch (e) {
            if (stream) {
                try {
                    stream.close(null);
                } catch {}
            }
            invocation.return_dbus_error('dev.obayy.Kairos.Error.Failed', `${e.message ?? e}`);
        } finally {
            if (ownsCapture)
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

    async _coglModule() {
        if (this._cogl !== undefined)
            return this._cogl;
        try {
            const mod = await import('gi://Cogl');
            this._cogl = mod.default ?? null;
        } catch {
            this._cogl = null;
        }
        return this._cogl;
    }

    async _downscale(texture) {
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
            const Cogl = await this._coglModule();
            if (!Cogl)
                return texture;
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

    async _unixOutputStreamClass() {
        if (this._unixOutStream !== undefined)
            return this._unixOutStream;
        try {
            const mod = await import('gi://GioUnix');
            this._unixOutStream = mod.default?.OutputStream ?? Gio.UnixOutputStream;
        } catch {
            this._unixOutStream = Gio.UnixOutputStream;
        }
        return this._unixOutStream;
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
            const lines = new TextDecoder().decode(bytes).trim().split('\n');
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
}
