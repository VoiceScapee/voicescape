import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startVisiblePoll, type VisibilityDocument } from "./visible-poll";

/** Minimal fake document: flip `hidden`, then fire visibilitychange. */
function fakeDoc(startHidden = false) {
  const listeners = new Set<() => void>();
  const doc: VisibilityDocument & { setHidden(h: boolean): void } = {
    hidden: startHidden,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    setHidden(h: boolean) {
      doc.hidden = h;
      for (const l of [...listeners]) l();
    },
  };
  return doc;
}

describe("startVisiblePoll (Vercel cost diet, Dec 11 2026)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("ticks at the interval while visible", () => {
    const fn = vi.fn();
    const stop = startVisiblePoll(fn, 10_000, { doc: fakeDoc() });
    vi.advanceTimersByTime(35_000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(30_000);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("immediate runs once on start, but not from a hidden tab", () => {
    const visible = vi.fn();
    const stopA = startVisiblePoll(visible, 10_000, {
      immediate: true,
      doc: fakeDoc(),
    });
    expect(visible).toHaveBeenCalledTimes(1);
    stopA();

    const hidden = vi.fn();
    const stopB = startVisiblePoll(hidden, 10_000, {
      immediate: true,
      doc: fakeDoc(true),
    });
    expect(hidden).not.toHaveBeenCalled();
    stopB();
  });

  it("skips ticks while hidden and refreshes immediately on return", () => {
    const doc = fakeDoc();
    const fn = vi.fn();
    const stop = startVisiblePoll(fn, 10_000, { immediate: true, doc });
    expect(fn).toHaveBeenCalledTimes(1);

    doc.setHidden(true);
    vi.advanceTimersByTime(60_000); // six ticks, all skipped
    expect(fn).toHaveBeenCalledTimes(1);

    doc.setHidden(false); // stale by >1 interval: refresh now
    expect(fn).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(10_000); // normal cadence resumes
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });

  it("a quick tab-flip does not refetch still-fresh data", () => {
    const doc = fakeDoc();
    const fn = vi.fn();
    const stop = startVisiblePoll(fn, 30_000, { immediate: true, doc });
    vi.advanceTimersByTime(5_000);
    doc.setHidden(true);
    vi.advanceTimersByTime(5_000);
    doc.setHidden(false);
    expect(fn).toHaveBeenCalledTimes(1); // only the immediate run
    stop();
  });

  it("stop removes the visibility listener", () => {
    const doc = fakeDoc();
    const fn = vi.fn();
    const stop = startVisiblePoll(fn, 10_000, { doc });
    stop();
    vi.advanceTimersByTime(60_000);
    doc.setHidden(true);
    doc.setHidden(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it("works with no document (SSR / tests)", () => {
    const fn = vi.fn();
    const stop = startVisiblePoll(fn, 10_000, { immediate: true, doc: null });
    vi.advanceTimersByTime(20_000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });
});
