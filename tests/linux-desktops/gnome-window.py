#!/usr/bin/env python3
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, Gdk


def main():
    title = sys.argv[1]
    width = int(sys.argv[2])
    height = int(sys.argv[3])
    r = int(sys.argv[4])
    g = int(sys.argv[5])
    b = int(sys.argv[6])
    rest = sys.argv[7:]
    flags = set()
    ready_file = None
    i = 0
    while i < len(rest):
        if rest[i] == "--ready" and i + 1 < len(rest):
            ready_file = rest[i + 1]
            i += 2
        else:
            flags.add(rest[i])
            i += 1

    wtype = Gtk.WindowType.POPUP if "--popup" in flags else Gtk.WindowType.TOPLEVEL
    win = Gtk.Window(type=wtype)
    win.set_title(title)
    win.set_default_size(width, height)
    win.set_size_request(width, height)
    if "--frameless" in flags or "--popup" in flags:
        win.set_decorated(False)
    if "--popup" in flags:
        win.set_accept_focus(False)
        win.move(0, 0)
    elif "--at" in flags:
        win.move(120, 90)

    css = Gtk.CssProvider()
    css.load_from_data(
        f"window, .fill {{ background-color: rgb({r}, {g}, {b}); background-image: none; border: none; box-shadow: none; }}".encode()
    )
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    )

    box = Gtk.Box()
    box.get_style_context().add_class("fill")
    box.set_size_request(width, height)
    win.add(box)

    wrote = [False]
    if ready_file:
        def on_map(_w, _e=None):
            if not wrote[0]:
                wrote[0] = True
                with open(ready_file, "w") as f:
                    f.write("mapped\n")
            return False
        win.connect("map-event", on_map)

    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    if "--popup" not in flags:
        win.present()
    Gtk.main()


if __name__ == "__main__":
    main()
