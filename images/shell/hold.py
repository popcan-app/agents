#!/usr/local/lib/agents/hold -IS
import ctypes
import os
import struct
import sys

FALLOCATE, IOCTL, IO_URING, ARCH = {
    "x86_64": (285, 16, 425, 0xC000003E),
    "aarch64": (47, 29, 425, 0xC00000B7),
}[os.uname().machine]

LOAD, EQUAL, AT_LEAST, SHIFT, AND, RETURN = 0x20, 0x15, 0x35, 0x74, 0x54, 0x06
NUMBER, MACHINE, SECOND = 0, 4, 24
ALLOW, NOT_SUPPORTED, NO_CALL = 0x7FFF0000, 0x0005005F, 0x00050026
X32 = 0x40000000

STEPS = [
    (LOAD, 0, 0, MACHINE),
    (EQUAL, 0, 11, ARCH),
    (LOAD, 0, 0, NUMBER),
    (AT_LEAST, 9, 0, X32),
    (EQUAL, 7, 0, FALLOCATE),
    (EQUAL, 7, 0, IO_URING),
    (EQUAL, 0, 4, IOCTL),
    (LOAD, 0, 0, SECOND),
    (SHIFT, 0, 0, 8),
    (AND, 0, 0, 0xFF),
    (EQUAL, 1, 0, ord("X")),
    (RETURN, 0, 0, ALLOW),
    (RETURN, 0, 0, NOT_SUPPORTED),
    (RETURN, 0, 0, NO_CALL),
]


class Program(ctypes.Structure):
    _fields_ = [("steps", ctypes.c_ushort), ("filter", ctypes.c_void_p)]


def main():
    if len(sys.argv) < 2:
        sys.exit("hold: no command")
    code = ctypes.create_string_buffer(b"".join(struct.pack("=HBBI", *s) for s in STEPS))
    program = Program(len(STEPS), ctypes.addressof(code))
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong]
    if prctl(38, 1, None, 0, 0) != 0 or prctl(22, 2, ctypes.addressof(program), 0, 0) != 0:
        sys.exit("hold: no filter: " + os.strerror(ctypes.get_errno()))
    os.nice(19)
    os.execvp(sys.argv[1], sys.argv[1:])


main()
