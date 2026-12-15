/** Пространственный индекс импортируемых точек. Не объединяет с существующим эскизом. */
export class DxfPointIndex {
  private readonly points: Array<{ x: number; y: number; id: string }> = [];
  private readonly cells = new Map<string, number[]>();
  private readonly overflow: number[] = [];
  constructor(private readonly tolerance = 0.001) {
    if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error("Некорректный допуск объединения точек DXF");
  }
  getOrCreate(x: number, y: number, create: () => string): string {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("DXF: неконечные координаты точки");
    const ix = Math.floor(x / this.tolerance), iy = Math.floor(y / this.tolerance);
    // Сохраняем правило прежнего линейного поиска: первая вставленная точка в допуске.
    const safe = Number.isSafeInteger(ix) && Number.isSafeInteger(iy) &&
      Number.isSafeInteger(ix - 1) && Number.isSafeInteger(ix + 1) &&
      Number.isSafeInteger(iy - 1) && Number.isSafeInteger(iy + 1);
    let match = Infinity;
    const inspect = (i: number): void => {
      const p = this.points[i];
      if (i < match && Math.hypot(p.x - x, p.y - y) < this.tolerance) match = i;
    };
    if (safe) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const i of this.cells.get(`${ix + dx},${iy + dy}`) ?? []) inspect(i);
      }
      for (const i of this.overflow) inspect(i);
    } else {
      // На крайне больших координатах номера ячеек неточны; важнее корректность.
      for (let i = 0; i < this.points.length; i++) inspect(i);
    }
    if (match !== Infinity) return this.points[match].id;
    const id = create();
    const i = this.points.push({ x, y, id }) - 1;
    if (safe) {
      const key = `${ix},${iy}`;
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(i); else this.cells.set(key, [i]);
    } else this.overflow.push(i);
    return id;
  }
}
