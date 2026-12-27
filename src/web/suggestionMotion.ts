/// <reference lib="dom" />

// Whether the person asked their system for less motion, read when a motion would start.
export function lessMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// The one motion of an element at a time, of its opacity and its transform.
export class Motion {
  private running: Animation | null = null;

  constructor(private readonly el: HTMLElement) {}

  // From where the last motion is now, or else from from. done runs at its end, at once with less motion.
  run(from: Keyframe, to: Keyframe, ms: number, done?: () => void): void {
    let start = from;
    if (this.running) {
      const { opacity, transform } = getComputedStyle(this.el);
      start = { opacity, transform };
    }
    this.stop();
    if (lessMotion() || typeof this.el.animate !== 'function') {
      done?.();
      return;
    }
    const running = this.el.animate([start, to], {
      duration: ms,
      easing: 'ease-out',
      // The last look stays until done has run, so nothing shows once more in between.
      fill: 'forwards',
    });
    this.running = running;
    running.onfinish = () => {
      this.running = null;
      done?.();
      running.cancel();
    };
  }

  stop(): void {
    this.running?.cancel();
    this.running = null;
  }
}
