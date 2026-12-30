#!/usr/bin/env python3
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, Gdk


def main():
    title = sys.argv[1]
    width = int(sys.argv[2])
    height = int(sys.argv[3])
    r = int(sys.argv[4]) / 255.0
    g = int(sys.argv[5]) / 255.0
    b = int(sys.argv[6]) / 255.0
    flags = set(sys.argv[7:])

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

    area = Gtk.DrawingArea()
    area.set_size_request(width, height)

    def on_draw(_widget, cr):
        cr.set_source_rgb(r, g, b)
        cr.paint()
        return False

    area.connect("draw", on_draw)
    win.add(area)
    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
