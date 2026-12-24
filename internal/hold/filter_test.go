package hold

import (
	"encoding/binary"
	"testing"
)

func answerTo(t *testing.T, steps []step, nr, machine uint32, arg uint64) uint32 {
	t.Helper()
	data := make([]byte, 64)
	binary.LittleEndian.PutUint32(data[0:], nr)
	binary.LittleEndian.PutUint32(data[4:], machine)
	binary.LittleEndian.PutUint64(data[24:], arg)
	var a uint32
	for i := 0; i < len(steps); i++ {
		s := steps[i]
		is := false
		switch s.code {
		case load:
			a = binary.LittleEndian.Uint32(data[s.k:])
			continue
		case shift:
			a >>= s.k
			continue
		case and:
			a &= s.k
			continue
		case answer:
			return s.k
		case equal:
			is = a == s.k
		case atLeast:
			is = a >= s.k
		default:
			t.Fatalf("step %d has the code %#x", i, s.code)
		}
		if is {
			i += int(s.jt)
		} else {
			i += int(s.jf)
		}
	}
	t.Fatal("the filter has no end")
	return 0
}

func TestFilter(t *testing.T) {
	t.Parallel()
	for goarch, m := range machines {
		steps, err := filter(goarch)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range []struct {
			name     string
			nr, arch uint32
			arg      uint64
			want     uint32
		}{
			{"write", 1, m.arch, 0, allow},
			{"write with an argument like an ioctl", 1, m.arch, 0x4030582A, allow},
			{"fallocate", m.fallocate, m.arch, 0, notSupported},
			{"io_uring_setup", m.uring, m.arch, 0, noCall},
			{"FS_IOC_RESVSP64", m.ioctl, m.arch, 0x4030582A, notSupported},
			{"FS_IOC_FSSETXATTR", m.ioctl, m.arch, 0x401C5820, notSupported},
			{"FS_IOC_RESVSP64 with high bits set", m.ioctl, m.arch, 0xFFFFFFFF4030582A, notSupported},
			{"TCGETS", m.ioctl, m.arch, 0x5401, allow},
			{"fallocate of x32", x32 | m.fallocate, m.arch, 0, noCall},
			{"a call of i386", 324, 0x40000003, 0, noCall},
			{"a call of 32-bit arm", 352, 0x40000028, 0, noCall},
		} {
			if got := answerTo(t, steps, c.nr, c.arch, c.arg); got != c.want {
				t.Errorf("%s: %s: %#x", goarch, c.name, got)
			}
		}
	}
	if _, err := filter("riscv64"); err == nil {
		t.Error("an unknown machine has a filter")
	}
}
