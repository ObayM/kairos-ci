//   gjs gnome-shell-harness.js modern|legacy PID,PID,...
const {Gio, GLib} = imports.gi;

const [variant, pidList] = imports.system.programArgs;
const pids = pidList.split(',').map(Number);
const dir = `${GLib.path_get_dirname(imports.system.programInvocationName)}/../../packaging/gnome-extension/${variant}`;

const stubGi = {
    Clutter: {ModifierType: {BUTTON1_MASK: 256, BUTTON2_MASK: 512, BUTTON3_MASK: 1024}},
    Cogl: {},
    Gio,
    GLib,
    Shell: {Screenshot: {}},
};

let source = new TextDecoder().decode(Gio.File.new_for_path(`${dir}/extension.js`).load_contents(null)[1]);
if (variant === 'modern') {
    source = source
        .replace(/^import Clutter from 'gi:\/\/Clutter';$/m, 'const Clutter = stubGi.Clutter;')
        .replace(/^import Cogl from 'gi:\/\/Cogl';$/m, 'const Cogl = stubGi.Cogl;')
        .replace(/^import Gio from 'gi:\/\/Gio';$/m, 'const Gio = stubGi.Gio;')
        .replace(/^import GLib from 'gi:\/\/GLib';$/m, 'const GLib = stubGi.GLib;')
        .replace(/^import Shell from 'gi:\/\/Shell';$/m, 'const Shell = stubGi.Shell;')
        .replace(/^import \{Extension\} from .*$/m, 'class Extension {}')
        .replace('export default class KairosFocus', 'var KairosFocus = class KairosFocus');
} else {
    source = source.replace(/^const \{Clutter, Cogl, Gio, GLib, Shell\} = imports\.gi;$/m, 'const {Clutter, Cogl, Gio, GLib, Shell} = stubGi;');
}
const make = new Function('global', 'stubGi', `${source}\nreturn ${variant === 'modern' ? 'new KairosFocus()' : 'init()'};`);

const handlers = new Map();
let nextId = 1;
const display = {
    focus_window: null,
    connect: (_signal, callback) => {
        handlers.set(nextId, callback);
        return nextId++;
    },
    disconnect: id => handlers.delete(id),
};
const windowFor = pid => ({
    get_id: () => pid,
    get_pid: () => pid,
    get_wm_class: () => `class-${pid}`,
    get_title: () => `title-${pid}`,
    connect: () => 1,
    disconnect: () => {},
});

const extension = make({display}, stubGi);
const loop = GLib.MainLoop.new(null, false);

Gio.bus_own_name(Gio.BusType.SESSION, 'org.gnome.Shell', Gio.BusNameOwnerFlags.NONE, null,
    () => {
        extension.enable();
        let i = 0;
        GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            display.focus_window = windowFor(pids[i++ % pids.length]);
            handlers.forEach(callback => callback());
            return GLib.SOURCE_CONTINUE;
        });
    },
    () => loop.quit());
loop.run();
