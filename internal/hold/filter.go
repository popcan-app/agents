package hold

import "errors"

var errMachine = errors.New("no filter for this machine")

type step struct {
	code   uint16
	jt, jf uint8
	k      uint32
}

type machine struct{ fallocate, ioctl, uring, arch uint32 }

var machines = map[string]machine{
	"amd64": {285, 16, 425, 0xC000003E},
	"arm64": {47, 29, 425, 0xC00000B7},
}

const (
	load    = 0x20
	equal   = 0x15
	atLeast = 0x35
	shift   = 0x74
	and     = 0x54
	answer  = 0x06

	number = 0
	arch   = 4
	second = 24

	allow        = 0x7FFF0000
	notSupported = 0x0005005F
	noCall       = 0x00050026

	x32 = 0x40000000
)

func filter(goarch string) ([]step, error) {
	m, ok := machines[goarch]
	if !ok {
		return nil, errMachine
	}
	return []step{
		{load, 0, 0, arch},
		{equal, 0, 11, m.arch},
		{load, 0, 0, number},
		{atLeast, 9, 0, x32},
		{equal, 7, 0, m.fallocate},
		{equal, 7, 0, m.uring},
		{equal, 0, 4, m.ioctl},
		{load, 0, 0, second},
		{shift, 0, 0, 8},
		{and, 0, 0, 0xFF},
		{equal, 1, 0, 'X'},
		{answer, 0, 0, allow},
		{answer, 0, 0, notSupported},
		{answer, 0, 0, noCall},
	}, nil
}
