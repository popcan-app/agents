package watch

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMain(m *testing.M) {
	if len(os.Args) == 3 && os.Args[1] == "--sync" {
		if Serve(os.Args[2], os.Stdin, os.Stdout) != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestADeletedFileThatIsOpenCounts(t *testing.T) {
	dir := t.TempDir()
	d, err := Open(dir, os.Args[0], "--sync", dir)
	if err != nil {
		t.Fatal(err)
	}
	before, err := d.Room()
	if err != nil || before.Free <= 0 {
		t.Fatal(before, err)
	}
	f, err := os.Create(filepath.Join(dir, "f"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := os.Remove(f.Name()); err != nil {
		t.Fatal(err)
	}
	const size = 256 << 20
	block := make([]byte, 1<<20)
	for i := range block {
		block[i] = byte(i * i)
	}
	for range size >> 20 {
		if _, err := f.Write(block); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Sync(); err != nil {
		t.Fatal(err)
	}
	after, err := d.Room()
	if err != nil || before.Free-after.Free < size/2 {
		t.Error(before, after, err)
	}
	if d.Written() < 0 {
		t.Error("less than nothing was written")
	}
}

func TestOpenNeedsAFolder(t *testing.T) {
	t.Parallel()
	if _, err := Open(filepath.Join(t.TempDir(), "none")); err == nil {
		t.Error("there is none")
	}
}
