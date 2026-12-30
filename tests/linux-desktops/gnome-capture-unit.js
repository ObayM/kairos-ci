// Deterministic gjs unit test for _capturing concurrency in both modern/capture.js and legacy/capture.js.
// Usage: gjs tests/linux-desktops/gnome-capture-unit.js modern|legacy
const {Gio, GLib} = imports.gi;

const [variant] = imports.system.programArgs;
const dir = `${GLib.path_get_dirname(imports.system.programInvocationName)}/../../packaging/gnome-extension/${variant}`;

const bytes = Gio.File.new_for_path(`${dir}/capture.js`).load_contents(null)[1];
let source = typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(bytes) : imports.byteArray.toString(bytes);

const pending = [];
const stubShell = {
    Screenshot: {
        composite_to_stream(_tex, _x, _y, _w, _h, _s, _c, _cx, _cy, _cs, _stream, cb) {
            pending.push(() => cb(null, {}));
        },
        composite_to_stream_finish(_res) {},
    },
};
const stubClutter = {
    ModifierType: {BUTTON1_MASK: 256, BUTTON2_MASK: 512, BUTTON3_MASK: 1024},
};

if (variant === 'modern') {
    source = source
        .replace(/^import Clutter from 'gi:\/\/Clutter';$/m, 'const Clutter = stubClutter;')
        .replace(/^import Gio from 'gi:\/\/Gio';$/m, 'const Gio = stubGio;')
        .replace(/^import GLib from 'gi:\/\/GLib';$/m, 'const GLib = stubGLib;')
        .replace(/^import Shell from 'gi:\/\/Shell';$/m, 'const Shell = stubShell;')
        .replace('export class WindowCapture', 'var WindowCapture = class WindowCapture');
} else {
    source = source
        .replace(/^const \{Clutter, Gio, GLib, Shell\} = imports\.gi;$/m, 'const Clutter = stubClutter, Gio = stubGio, GLib = stubGLib, Shell = stubShell;');
}

const fakeWindow = {
    get_id: () => 42,
    get_pid: () => 999,
    get_frame_rect: () => ({x: 0, y: 0, width: 200, height: 100}),
    frame_rect_to_client_rect: r => r,
    get_compositor_private: () => ({
        is_destroyed: () => false,
        paint_to_content: () => ({
            get_texture: () => ({get_width: () => 200, get_height: () => 100}),
        }),
    }),
};

const fakeGlobal = {
    display: {focus_window: fakeWindow},
    get_pointer: () => [50, 50, 0],
};

class FakeStream {
    close() {}
}
const stubGio = Object.create(Gio);
stubGio.UnixOutputStream = FakeStream;

const make = new Function('global', 'stubClutter', 'stubGio', 'stubGLib', 'stubShell', `${source}\nreturn WindowCapture;`);
const WindowCapture = make(fakeGlobal, stubClutter, stubGio, GLib, stubShell);

const cap = new WindowCapture();
cap._authorize = async () => true;
if (variant === 'modern')
    cap._unixOutputStreamClass = async () => FakeStream;

function makeInvocation() {
    let result = null;
    let err = null;
    let resolve;
    const done = new Promise(r => { resolve = r; });
    const inv = {
        get_sender: () => ':1.1',
        return_value: v => { result = v.deepUnpack(); resolve(); },
        return_dbus_error: (name, msg) => { err = `${name}: ${msg}`; resolve(); },
    };
    return {inv, done, get result() { return result; }, get err() { return err; }};
}

const fdList = {get: () => 0};
const loop = GLib.MainLoop.new(null, false);

(async () => {
    const c1 = makeInvocation();
    const c2 = makeInvocation();
    const c3 = makeInvocation();

    // Start c1; it pauses inside composite_to_stream with _capturing === true.
    const p1 = cap.captureWindow([42, 999, 'a'.repeat(64), 0], c1.inv, fdList);
    // Let c1 reach composite_to_stream.
    await new Promise(r => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { r(); return GLib.SOURCE_REMOVE; }));
    if (pending.length !== 1)
        throw new Error(`expected 1 pending composite, got ${pending.length}`);
    if (!cap._capturing)
        throw new Error('expected _capturing to be true while c1 is in flight');

    // c2 arrives while c1 is in flight: must return [false] AND keep _capturing === true.
    await cap.captureWindow([42, 999, 'a'.repeat(64), 0], c2.inv, fdList);
    await c2.done;
    if (c2.err || !c2.result || c2.result[0] !== false)
        throw new Error(`c2 expected [false], got result=${JSON.stringify(c2.result)} err=${c2.err}`);
    if (!cap._capturing)
        throw new Error('BUG: early-returning c2 cleared _capturing while c1 was still running');

    // c3 arrives while c1 is STILL in flight: must ALSO return [false] (regression test for old finally bug).
    await cap.captureWindow([42, 999, 'a'.repeat(64), 0], c3.inv, fdList);
    await c3.done;
    if (c3.err || !c3.result || c3.result[0] !== false)
        throw new Error(`c3 expected [false], got result=${JSON.stringify(c3.result)} err=${c3.err}`);
    if (pending.length !== 1)
        throw new Error(`expected still only 1 pending composite, got ${pending.length}`);

    // Finish c1: must return [true] and release _capturing.
    pending.shift()();
    await p1;
    await c1.done;
    if (c1.err || !c1.result || c1.result[0] !== true)
        throw new Error(`c1 expected [true], got result=${JSON.stringify(c1.result)} err=${c1.err}`);
    if (cap._capturing)
        throw new Error('expected _capturing to be false after c1 completed');

    // c4 after c1 finishes must succeed cleanly.
    const c4 = makeInvocation();
    const p4 = cap.captureWindow([42, 999, 'a'.repeat(64), 0], c4.inv, fdList);
    await new Promise(r => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { r(); return GLib.SOURCE_REMOVE; }));
    if (pending.length !== 1)
        throw new Error(`c4 expected 1 pending composite, got ${pending.length}`);
    pending.shift()();
    await p4;
    await c4.done;
    if (c4.err || !c4.result || c4.result[0] !== true)
        throw new Error(`c4 expected [true], got result=${JSON.stringify(c4.result)} err=${c4.err}`);

    cap.destroy();
    print(`ok   gnome-capture-unit (${variant}): concurrent _capturing lock preserved and released`);
    loop.quit();
})().catch(e => {
    printerr(`FAIL gnome-capture-unit (${variant}): ${e.stack || e}`);
    imports.system.exit(1);
});

loop.run();
