// Зонд №6: IsSame для дедупликации рёбер.
import { initOcct, occtModule } from "../packages/cad-kernel/dist/index.js";
await initOcct();
const O = occtModule();
const box = new O.BRepPrimAPI_MakeBox_1(20, 20, 10).Shape();
const exp = new O.TopExp_Explorer_2(box, O.TopAbs_ShapeEnum.TopAbs_EDGE, O.TopAbs_ShapeEnum.TopAbs_SHAPE);
const list = [];
while (exp.More()) {
  const edge = O.TopoDS.Edge_1(exp.Current());
  let dup = false;
  for (const seen of list) { if (edge.IsSame(seen)) { dup = true; break; } }
  if (!dup) list.push(edge);
  exp.Next();
}
console.log("unique edges:", list.length);
console.log("IsSame exists:", typeof list[0]?.IsSame);
