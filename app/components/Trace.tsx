/**
 * The vital-signs line on the composer's top edge (DESIGN.md, landing).
 * Flat until the field holds a valid store URL, then it draws one
 * heartbeat. Purely decorative — the send button carries the state.
 */

const FLAT = "M0 12 H720";
const BEAT = "M0 12 H96 l6 -2 l6 2 H132 l5 4 l7 -15 l8 21 l6 -13 l4 3 H190 l8 -3 l8 3 H720";

export function Trace({ ready }: { ready: boolean }) {
  return (
    <svg className={`trace${ready ? " ready" : ""}`} viewBox="0 0 720 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {/* Keyed so the heartbeat redraws every time the URL turns valid. */}
      <path key={ready ? "beat" : "flat"} d={ready ? BEAT : FLAT} className="trace-line" pathLength={1} />
    </svg>
  );
}
