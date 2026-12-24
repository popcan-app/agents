package hold

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"golang.org/x/sys/unix"
)

const role = "HOLD_TEST_ROLE"

func TestMain(m *testing.M) {
	switch os.Getenv(role) {
	case "hold":
		_ = os.Setenv(role, "attack")
		fmt.Println(Exec([]string{os.Args[0], "a  b"}))
		os.Exit(1)
	case "attack":
		if len(os.Args) == 2 {
			child := exec.Command(os.Args[0], "a  b", "child")
			child.Stdout = os.Stdout
			if child.Run() == nil {
				os.Exit(1)
			}
		}
		attack()
		os.Exit(7)
	}
	os.Exit(m.Run())
}

func attack() {
	f, err := os.Create(os.Getenv("HOLD_TEST_FILE"))
	if err != nil {
		fmt.Println(err)
		return
	}
	fmt.Println(os.Args[1])
	fmt.Println("fallocate", errors.Is(unix.Fallocate(int(f.Fd()), 0, 0, 1<<20), unix.EOPNOTSUPP))
	for _, request := range []uintptr{0x4030582A, 0x401C5820} {
		_, _, no := unix.Syscall(unix.SYS_IOCTL, f.Fd(), request, 0)
		fmt.Println("ioctl", no == unix.EOPNOTSUPP)
	}
	_, _, no := unix.Syscall(unix.SYS_IO_URING_SETUP, 1, 0, 0)
	fmt.Println("io_uring", no == unix.ENOSYS)
	nice, _ := unix.Getpriority(unix.PRIO_PROCESS, 0)
	fmt.Println("priority", 20-nice)
	n, err := f.WriteString("written")
	fmt.Println(n, err)
}

func TestExec(t *testing.T) {
	t.Parallel()
	c := exec.Command(os.Args[0])
	c.Env = append(os.Environ(), role+"=hold", "HOLD_TEST_FILE="+filepath.Join(t.TempDir(), "f"))
	out, err := c.CombinedOutput()
	const one = "a  b\nfallocate true\nioctl true\nioctl true\nio_uring true\npriority 19\n7 <nil>\n"
	if string(out) != one+one || c.ProcessState.ExitCode() != 7 {
		t.Errorf("%v\n%s", err, out)
	}
}

func TestExecWithoutACommand(t *testing.T) {
	t.Parallel()
	if err := Exec([]string{"no-such-command"}); !errors.Is(err, exec.ErrNotFound) {
		t.Error(err)
	}
}

func TestNumbersAreTheKernels(t *testing.T) {
	t.Parallel()
	arch := map[string]uint32{"amd64": unix.AUDIT_ARCH_X86_64, "arm64": unix.AUDIT_ARCH_AARCH64}
	if got := (machine{unix.SYS_FALLOCATE, unix.SYS_IOCTL, unix.SYS_IO_URING_SETUP, arch[runtime.GOARCH]}); got != machines[runtime.GOARCH] {
		t.Errorf("%+v", got)
	}
}
