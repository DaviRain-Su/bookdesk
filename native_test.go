package main

import (
	"os/exec"
	"syscall"
	"testing"
)

func resetNativeRegistry(t *testing.T) {
	t.Helper()
	nativeMu.Lock()
	previous := nativeRuns
	nativeRuns = map[string]*nativeRun{}
	nativeMu.Unlock()
	t.Cleanup(func() {
		nativeMu.Lock()
		nativeRuns = previous
		nativeMu.Unlock()
	})
}

func TestNativeRegistryKeepsConcurrentRuns(t *testing.T) {
	resetNativeRegistry(t)
	runA := &nativeRun{done: make(chan struct{})}
	runB := &nativeRun{done: make(chan struct{})}
	nativeRegister(runA, "turn-a")
	nativeRegister(runB, "turn-b")

	// A 先结束时只能注销 A，不能把仍在运行的 B 从注册表移除。
	nativeUnregister(runA, "turn-a")
	nativeMu.Lock()
	_, hasA := nativeRuns["turn-a"]
	registeredB := nativeRuns["turn-b"]
	count := len(nativeRuns)
	nativeMu.Unlock()
	if hasA || registeredB != runB || count != 1 {
		t.Fatalf("out-of-order unregister damaged registry: hasA=%v runB=%p count=%d", hasA, registeredB, count)
	}

	// 即使 ID 被误传，也不能用另一个 run 的注销删掉当前项。
	nativeUnregister(runA, "turn-b")
	nativeMu.Lock()
	registeredB = nativeRuns["turn-b"]
	nativeMu.Unlock()
	if registeredB != runB {
		t.Fatal("unregistering a different run removed turn-b")
	}

	nativeUnregister(runB, "turn-b")
	nativeMu.Lock()
	count = len(nativeRuns)
	nativeMu.Unlock()
	if count != 0 {
		t.Fatalf("expected empty registry, got %d runs", count)
	}
}

func TestNativeCancelTargetsTurnID(t *testing.T) {
	resetNativeRegistry(t)
	cmdA := &exec.Cmd{}
	cmdB := &exec.Cmd{}
	runA := &nativeRun{cmd: cmdA, done: make(chan struct{})}
	runB := &nativeRun{cmd: cmdB, done: make(chan struct{})}
	nativeRegister(runA, "turn-a")
	nativeRegister(runB, "turn-b")

	type killCall struct {
		cmd *exec.Cmd
		sig syscall.Signal
	}
	kills := make(chan killCall, 4)
	previousKill := nativeKillGroup
	nativeKillGroup = func(cmd *exec.Cmd, sig syscall.Signal) {
		kills <- killCall{cmd: cmd, sig: sig}
	}
	t.Cleanup(func() {
		// 让取消的兜底 goroutine 退出，确保测试从不向真实进程发信号。
		close(runA.done)
		close(runB.done)
		nativeKillGroup = previousKill
	})

	nativeCancel("unknown-turn")
	if len(kills) != 0 || runA.isCancelled() || runB.isCancelled() {
		t.Fatal("unknown turn ID cancelled a run or sent a signal")
	}
	// 没有 ID 时并发请求不能被随机选中；单请求的旧行为仍保留。
	nativeCancel("")
	if len(kills) != 0 || runA.isCancelled() || runB.isCancelled() {
		t.Fatal("empty turn ID selected one of two concurrent runs")
	}

	nativeCancel("turn-a")
	if !runA.isCancelled() || runB.isCancelled() {
		t.Fatalf("cancel hit wrong runs: A=%v B=%v", runA.isCancelled(), runB.isCancelled())
	}
	if len(kills) != 1 {
		t.Fatalf("turn-a sent %d signals, expected 1", len(kills))
	}
	call := <-kills
	if call.cmd != cmdA || call.sig != syscall.SIGTERM {
		t.Fatalf("turn-a signal = (%p, %v), expected (%p, SIGTERM)", call.cmd, call.sig, cmdA)
	}

	nativeCancel("turn-b")
	if !runB.isCancelled() {
		t.Fatal("turn-b was not cancelled")
	}
	if len(kills) != 1 {
		t.Fatalf("turn-b left %d queued signals, expected 1", len(kills))
	}
	call = <-kills
	if call.cmd != cmdB || call.sig != syscall.SIGTERM {
		t.Fatalf("turn-b signal = (%p, %v), expected (%p, SIGTERM)", call.cmd, call.sig, cmdB)
	}
}
