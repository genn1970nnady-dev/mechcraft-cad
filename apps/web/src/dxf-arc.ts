/** DXF ARC задаётся против часовой стрелки; середина определяет нужную из двух дуг. */
export function dxfArcAngles(a: number, middle: number, b: number): { start: number; end: number } {
  const fullTurn = 2 * Math.PI;
  const ccw = (angle: number) => ((angle % fullTurn) + fullTurn) % fullTurn;
  return ccw(middle - a) <= ccw(b - a) + 1e-12
    ? { start: a, end: b }
    : { start: b, end: a };
}
