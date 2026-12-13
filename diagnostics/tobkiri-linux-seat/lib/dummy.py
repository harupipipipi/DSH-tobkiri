"""One inert SDL2 window, no system input, wall-clock waits or real display driver."""
import base64
import ctypes as c
import json
import os
import struct
import sys


def require(value):
    if not value:
        raise ValueError("fixture refused")


def emit(**fields):
    print(json.dumps(fields, separators=(",", ":")), flush=True)


def main():
    require(sys.platform == "linux" and sys.argv[1:] == ["--sdl-dummy-only"])
    require(os.environ.get("SDL_VIDEODRIVER") == "dummy")
    require(os.environ.get("SDL_RENDER_DRIVER") == "software")
    require(c.sizeof(c.c_void_p) == 8 and sys.byteorder == "little")
    sdl = c.CDLL("/usr/lib/x86_64-linux-gnu/libSDL2-2.0.so.0")

    def bind(name, result, *parameters):
        call = getattr(sdl, "SDL_" + name)
        call.restype, call.argtypes = result, parameters
        return call

    ptr, num, u32, byte, string = c.c_void_p, c.c_int, c.c_uint32, c.c_uint8, c.c_char_p
    start = bind("VideoInit", num, string)
    driver = bind("GetCurrentVideoDriver", string)
    quit_video = bind("VideoQuit", None)
    quit_all = bind("Quit", None)
    create = bind("CreateWindow", ptr, string, num, num, num, num, u32)
    window_id = bind("GetWindowID", u32, ptr)
    destroy = bind("DestroyWindow", None, ptr)
    renderer = bind("CreateRenderer", ptr, ptr, num, u32)
    destroy_renderer = bind("DestroyRenderer", None, ptr)
    color = bind("SetRenderDrawColor", num, ptr, byte, byte, byte, byte)
    fill = bind("RenderFillRect", num, ptr, ptr)
    pixels = bind("RenderReadPixels", num, ptr, ptr, u32, ptr, num)
    pixel_format = bind("MasksToPixelFormatEnum", u32, num, u32, u32, u32, u32)
    push = bind("PushEvent", num, ptr)
    peep = bind("PeepEvents", num, ptr, num, num, u32, u32)
    window = canvas = None
    down, up, text = 0x401, 0x402, 0x303  # SDL2 event types
    width, height = 32, 16
    try:
        require(start(b"dummy") == 0 and driver() == b"dummy")
        window = create(b"Fixture", 0, 0, width, height, 0)
        require(window)
        seat = window_id(window)
        require(seat)
        canvas = renderer(window, -1, 1)  # SDL_RENDERER_SOFTWARE
        rgba = pixel_format(32, 255, 65280, 16711680, 4278190080)
        require(canvas and rgba)
        emit(driver="dummy", window=seat)

        def rect(x, y, w, h, shade):
            require(color(canvas, shade, shade, shade, 255) == 0)
            require(fill(canvas, (num * 4)(x, y, w, h)) == 0)

        def capture(focused, value):
            rect(0, 0, width, height, 8)
            rect(2, 2, 28, 12, 127 if focused else 65)
            rect(3, 3, 26, 10, 0)
            glyphs = {79: (14, 17, 17, 17, 17, 17, 14), 75: (17, 18, 20, 24, 20, 18, 17)}
            for n, char in enumerate(value):
                for y, row in enumerate(glyphs[char]):
                    for x in range(5):
                        if row & (16 >> x):
                            rect(10 + n * 6 + x, 5 + y, 1, 1, 255)
            memory = (byte * (width * height * 4))()
            require(pixels(canvas, None, rgba, memory, width * 4) == 0)
            emit(frame=base64.b64encode(memory).decode("ascii"), window=seat)

        # SDL2's public button and text structures. The queue is private to this
        # process. Never pump desktop events, send native input or use a clipboard.
        event_buffer = c.c_uint64 * 16

        def queue(kind):
            event = event_buffer()
            if kind == text:
                struct.pack_into("=III32s", event, 0, kind, 0, seat, b"OK")
            else:
                struct.pack_into("=IIIIBBBBii", event, 0, kind, 0, seat, 0, 1, kind == down, 1, 0, 8, 8)
            require(push(event) == 1)

        def receive(kind):
            event = event_buffer()
            require(peep(event, 1, 2, kind, kind) == 1)  # SDL_GETEVENT
            code, _, target = struct.unpack_from("=III", event)
            require(code == kind and target == seat)
            if kind == text:
                return struct.unpack_from("=32s", event, 12)[0].split(b"\0", 1)[0]
            button, pressed, clicks, _, x, y = struct.unpack_from("=BBBBii", event, 16)
            require(button == 1 and pressed == (kind == down) and clicks == 1)
            return 3 <= x < 29 and 3 <= y < 13

        # No arbitrary coordinates, text, target, path or additional operation.
        sequence = [b"frame", b"click", b"frame", b"text", b"frame"]
        focused, value = False, b""
        for index in range(len(sequence) + 1):
            command = sys.stdin.buffer.readline(12)
            if command in (b"", b"stop\n"):
                break
            require(index < len(sequence) and command == sequence[index] + b"\n")
            require(driver() == b"dummy" and window_id(window) == seat)
            if command == b"click\n":
                queue(down)
                queue(up)
                emit(queued="click", window=seat)
            elif command == b"text\n":
                require(focused)
                queue(text)
                emit(queued="text", window=seat)
            else:
                if index == 2:
                    focused = receive(down) and receive(up)
                if index == 4:
                    value = receive(text)
                capture(focused, value)
    finally:
        if canvas:
            destroy_renderer(canvas)
        if window:
            destroy(window)
        quit_video()
        quit_all()
    emit(released=driver() is None)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
