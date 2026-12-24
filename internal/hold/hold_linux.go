package hold

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Exec becomes the command. It returns only when that failed.
func Exec(argv []string) error {
	steps, err := filter(runtime.GOARCH)
	if err != nil {
		return err
	}
	file, err := exec.LookPath(argv[0])
	if err != nil {
		return err
	}
	code := make([]unix.SockFilter, len(steps))
	for i, s := range steps {
		code[i] = unix.SockFilter{Code: s.code, Jt: s.jt, Jf: s.jf, K: s.k}
	}
	program := unix.SockFprog{Len: uint16(len(code)), Filter: &code[0]}
	runtime.LockOSThread()
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return fmt.Errorf("no new privileges: %w", err)
	}
	if _, _, no := unix.RawSyscall(unix.SYS_PRCTL, unix.PR_SET_SECCOMP, unix.SECCOMP_MODE_FILTER, uintptr(unsafe.Pointer(&program))); no != 0 {
		return fmt.Errorf("no filter: %w", no)
	}
	if err := unix.Setpriority(unix.PRIO_PROCESS, 0, 19); err != nil {
		return fmt.Errorf("priority: %w", err)
	}
	return unix.Exec(file, argv, os.Environ())
}
