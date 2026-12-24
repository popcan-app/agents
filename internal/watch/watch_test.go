package watch

import (
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

const gib = 1 << 30

type fakeDisk struct {
	mu sync.Mutex
	// late makes Room tell what was written only after a sync.
	late                       bool
	free, files, wrote, hidden int64
	syncs                      int
	syncTime                   time.Duration
	roomErr, syncErr           error
}

func (d *fakeDisk) Room() (Room, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return Room{d.free, d.files}, d.roomErr
}

func (d *fakeDisk) Written() int64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.late {
		return 0
	}
	return d.wrote
}

func (d *fakeDisk) Sync() error {
	time.Sleep(d.syncTime)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.syncs++
	d.free, d.hidden = d.free-d.hidden, 0
	return d.syncErr
}

func (d *fakeDisk) write(n int64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.wrote += n
	if d.late {
		d.hidden += n
	} else {
		d.free -= n
	}
}

func (d *fakeDisk) set(change func()) {
	d.mu.Lock()
	defer d.mu.Unlock()
	change()
}

var limits = Limits{Floor: 2 * gib, Disk: 2 * gib, Files: 1000, Time: time.Hour}

func run(t *testing.T, d *fakeDisk, during func()) (time.Duration, error) {
	t.Helper()
	var err error
	var took time.Duration
	synctest.Test(t, func(*testing.T) {
		began := time.Now()
		go during()
		err = Run(d, limits)
		took = time.Since(began)
		time.Sleep(time.Hour)
	})
	return took, err
}

func TestRunEnds(t *testing.T) {
	t.Parallel()
	broken := errors.New("broken")
	for _, c := range []struct {
		name   string
		disk   *fakeDisk
		during func(d *fakeDisk)
		want   error
		within time.Duration
	}{
		{"when the time is over", &fakeDisk{free: 9 * gib}, func(*fakeDisk) {}, ErrOver, time.Hour + pause},
		{"at once below the floor", &fakeDisk{free: 2*gib - 1}, func(*fakeDisk) {}, ErrFull, 0},
		{"when more goes than may", &fakeDisk{free: 90 * gib}, func(d *fakeDisk) {
			time.Sleep(time.Minute)
			d.write(2*gib + 1)
		}, ErrFull, time.Minute + pause},
		{"when somebody else takes the floor", &fakeDisk{free: 3 * gib}, func(d *fakeDisk) {
			time.Sleep(time.Minute)
			d.set(func() { d.free = 2*gib - 1 })
		}, ErrFull, time.Minute + pause},
		{"when too many files are made", &fakeDisk{free: 9 * gib, files: 5000}, func(d *fakeDisk) {
			time.Sleep(time.Minute)
			d.set(func() { d.files -= 1001 })
		}, ErrFull, time.Minute + pause},
		{"when a disk that tells late takes much at once", &fakeDisk{free: 90 * gib, late: true, syncTime: time.Minute}, func(d *fakeDisk) {
			time.Sleep(time.Minute)
			d.write(2*gib + 1)
		}, ErrFull, time.Minute + pause},
		{"when a disk that tells late fills during a slow sync", &fakeDisk{free: 90 * gib, late: true, syncTime: time.Minute}, func(d *fakeDisk) {
			for range 5 {
				d.write(gib / 2)
				time.Sleep(time.Second)
			}
		}, ErrFull, 5 * time.Second},
		{"when the disk does not answer", &fakeDisk{free: 9 * gib}, func(d *fakeDisk) {
			time.Sleep(time.Minute)
			d.set(func() { d.roomErr = broken })
		}, broken, time.Minute + pause},
		{"when a sync fails", &fakeDisk{free: 9 * gib, late: true, syncErr: broken}, func(d *fakeDisk) { d.write(gib) }, broken, time.Second},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			if took, err := run(t, c.disk, func() { c.during(c.disk) }); !errors.Is(err, c.want) || took > c.within {
				t.Error(err, took)
			}
		})
	}
}

func TestRunLetsGoOn(t *testing.T) {
	t.Parallel()
	for name, d := range map[string]*fakeDisk{"exact": {free: 90 * gib}, "late": {free: 90 * gib, late: true}} {
		_, err := run(t, d, func() {
			for range 40 {
				time.Sleep(time.Second)
				d.write(gib / 10)
				d.set(func() { d.free += gib / 10 })
			}
		})
		if !errors.Is(err, ErrOver) || d.late && d.syncs == 0 {
			t.Error(name, err, d.syncs)
		}
	}
}

func TestParse(t *testing.T) {
	t.Parallel()
	folder, l, err := Parse([]string{"/workspace", "1", "2", "3", "4"})
	if folder != "/workspace" || l != (Limits{1, 2, 3, 4 * time.Second}) || err != nil {
		t.Error(folder, l, err)
	}
	for _, args := range [][]string{nil, {"/", "1", "2", "3"}, {"/", "1", "2", "3", "x"}, {"/", "-1", "2", "3", "4"}, {"/", "1", "2", "3", "4", "5"}} {
		if _, _, err := Parse(args); err == nil {
			t.Error("taken: ", args)
		}
	}
}

func TestExact(t *testing.T) {
	t.Parallel()
	line := func(folder, kind string) string {
		return "36 35 98:0 /mnt1 " + folder + " rw,noatime master:1 - " + kind + " /dev/root rw\n"
	}
	for mounts, want := range map[string]bool{
		line("/", "overlay") + line("/workspace", "ext4"): true,
		line("/workspace", "xfs"):                         true,
		line("/workspace", "btrfs"):                       false,
		line("/", "ext4") + line("/workspace", "overlay"): false,
		line("/home/bun", "ext4") + line("/work", "ext4"): false,
		"": false, "\n": false, "a - \n" + line("/x", "xfs"): false,
	} {
		if got := exact(mounts, "/workspace"); got != want {
			t.Errorf("%q: %v", mounts, got)
		}
	}
}

func TestWritten(t *testing.T) {
	t.Parallel()
	io := "8:0 rbytes=9 wbytes=100 rios=1\n253:0 rbytes=9 wbytes=70 rios=1\n"
	memory := "anon 5\nfile 6\nfile_dirty 10\nfile_writeback 3\nfile_dirty_other 50\n"
	if got := written(io, memory); got != 113 {
		t.Error(got)
	}
	if got := written("", ""); got != 0 {
		t.Error(got)
	}
}
