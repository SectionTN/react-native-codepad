import { div } from './dom';
import { makeLayer, raiseLayer } from './suggestionLayer';

// How long the two halves of a double click lie apart at most.
const COVER_MS = 300;
// Half of the smallest place a finger needs.
export const FINGER_REACH = 24;
// The most time between a finger that lifts and its click.
export const TAP_MS = 400;

// Lies over the place of a click that took an item, since its second half can come after the list and the editor are gone.
export class SuggestionCover {
  private layer: HTMLDivElement | null = null;
  private ends: ReturnType<typeof setTimeout> | undefined;

  // Inside around, as the list. reach is how far it goes from the click.
  show(around: Element, x: number, y: number, reach: number): void {
    this.leave();
    const layer = makeLayer();
    layer.dataset.codepadSuggestions = 'cover';
    const size = `width:${2 * reach}px;height:${2 * reach}px;`;
    const place = div(`position:fixed;left:${x - reach}px;top:${y - reach}px;${size}`);
    // The click of a press that began on it is waited for, or it would go to what is under it.
    place.addEventListener('pointerdown', (e) => {
      clearTimeout(this.ends);
      place.setPointerCapture(e.pointerId);
    });
    const until = performance.now() + COVER_MS;
    for (const type of ['pointerup', 'pointercancel'] as const)
      place.addEventListener(type, (e) =>
        this.leaveIn(Math.max(until - performance.now(), e.pointerType === 'mouse' ? 0 : TAP_MS)),
      );
    place.addEventListener('click', () => this.leaveIn(Math.max(until - performance.now(), 0)));
    layer.append(place);
    raiseLayer(layer, around);
    this.layer = layer;
    this.leaveIn(COVER_MS);
  }

  // A list that opens meanwhile gives nothing there either.
  stayInFront(): void {
    const around = this.layer?.parentElement;
    if (this.layer && around) raiseLayer(this.layer, around);
  }

  private leaveIn(millis: number): void {
    clearTimeout(this.ends);
    this.ends = setTimeout(() => this.leave(), millis);
  }

  private leave(): void {
    clearTimeout(this.ends);
    this.layer?.remove();
    this.layer = null;
  }
}
