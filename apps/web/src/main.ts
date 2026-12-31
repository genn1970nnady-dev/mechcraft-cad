import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import "./style.css";
import {
  createLocalKernel,
  initOcct,
  occtReady,
  occtModule,
  profileGuideColumns,
  type CadKernel,
  type CutSpec,
  type LoftGuide,
  type MeshData,
  type ProfileLoop
} from "@mechcraft/cad-kernel";
import { parseDxf, type DxfParseResult } from "./dxf-import";
import { dxfArcAngles } from "./dxf-arc";
import { DxfPointIndex } from "./dxf-point-index";
import { parseFormula, sampleFormula } from "@mechcraft/formula";
import {
  addFeature,
  createFeatureGraph,
  expandPatternNodes,
  patternParamsOf,
  evaluateFeatureGraph,
  insertFeature,
  moveFeatureTo,
  removeFeature,
  suppressFeature,
  updateParameters,
  type FeatureGraph,
  type PatternInstance,
  type FeatureNode
} from "@mechcraft/feature-graph";
import { parseProject, serializeProject, type ProjectDoc } from "@mechcraft/project-format";
import { buildDrawing, drawingToPdf, type DrawingDoc, type Seg2, type ViewId, type BaseViewId, type ThreadSpec, type BomRow } from "@mechcraft/hlr";
import {
  addConstraint,
  arcPolyline,
  circumCircle,
  createSketch,
  extractProfileLoops,
  findCircle,
  findLine,
  findPoint,
  removeConstraint,
  setConstraintValue,
  setPointFixed,
  solveSketch,
  clampedKnots,
  splineControlPolyline,
  splinePolyline,
  superellipsePolyline,
  type Sketch,
  type SketchConstraint,
  type SolveResult
} from "@mechcraft/sketch-solver";

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Application root #app was not found");

app.innerHTML = `
  <div class="shell">
    <header class="topbar">
      <div class="brand">⚙ <b>MechCraft</b> CAD <span class="tag">1.2 PARAMETRIC CORE</span></div>
      <div class="toolbar">
        <button id="new">Новый</button>
        <button id="undo" title="Отменить (Ctrl+Z)" disabled>↶</button>
        <button id="redo" title="Повторить (Ctrl+Y)" disabled>↷</button>
        <span id="historyLabel" class="muted" style="font-size:11px"></span>
        <button id="save">Сохранить JSON</button>
        <button id="open">Открыть</button>
        <button id="stl" class="primary">Экспорт STL</button>
        <button id="exportStep" title="Экспорт тела в STEP (B-rep, OCCT, мм)">Экспорт STEP</button>
        <button id="exportIges" title="Экспорт тела в IGES (B-rep, OCCT, мм)">Экспорт IGES</button>
        <button id="exportStl" title="Экспорт тела в STL (тесселяция OCCT, мм) — для 3D-печати">Экспорт STL</button>
        <label id="stlAsciiField" title="ASCII-STL: текстовый формат — читается редактором и диффами, крупнее бинарного в ~5 раз. Снят — бинарный STL" class="tbloption"><input type="checkbox" id="stlAscii"> ASCII</label>
        <button id="drawingDxf" title="Экспорт чертежа в DXF (мм, слои VISIBLE/HIDDEN/FRAME/TITLE)" disabled>DXF чертежа</button>
        <button id="drawingPdf" title="Экспорт чертежа в векторный PDF (A4 альбомный, мм → pt, штриховые скрытые линии)" disabled>PDF чертежа</button>
        <label id="drawingBaseField" title="База главного вида: с какой стороны наблюдатель. Вид сверху строится под главным, вид слева — справа, проекционная связь ГОСТ 2.305 сохраняется" hidden>База
          <select id="drawingBase">
            <option value="front">Спереди</option>
            <option value="back">Сзади</option>
            <option value="left">Слева</option>
            <option value="right">Справа</option>
            <option value="top">Сверху</option>
            <option value="bottom">Снизу</option>
          </select>
        </label>
        <label id="drawingScaleField" title="Масштаб чертежа из ряда ГОСТ 2.302. «Авто» — подбор по листу. Если явный масштаб не помещается, он уменьшается по ряду с предупреждением" hidden>Масштаб
          <select id="drawingScale">
            <option value="auto">Авто</option>
            <option value="2">2:1</option>
            <option value="1">1:1</option>
            <option value="0.5">1:2</option>
            <option value="0.4">1:2.5</option>
            <option value="0.25">1:4</option>
            <option value="0.2">1:5</option>
            <option value="0.1">1:10</option>
            <option value="0.05">1:20</option>
            <option value="0.04">1:25</option>
            <option value="0.025">1:40</option>
            <option value="0.02">1:50</option>
            <option value="0.01">1:100</option>
          </select>
        </label>
        <label id="drawingRaField" title="Шероховатость Ra (ГОСТ 2.310): знак со значением и знак в скобках в правом верхнем углу листа — одинаково для всех поверхностей" hidden>Шероховатость
          <select id="drawingRa">
            <option value="">—</option>
            <option value="0.8">Ra 0.8</option>
            <option value="1.6">Ra 1.6</option>
            <option value="3.2">Ra 3.2</option>
            <option value="6.3">Ra 6.3</option>
            <option value="12.5">Ra 12.5</option>
            <option value="25">Ra 25</option>
            <option value="40">Ra 40</option>
          </select>
        </label>
        <label id="drawingIsoField" title="Добавить прямоугольную изометрию по ГОСТ 2.317 (наблюдатель в октанте +X+Y+Z) четвёртым видом" hidden><input type="checkbox" id="drawingIso"> Изометрия</label>
        <label id="drawingSectionField" title="Разрез А-А: половина тела между зрителем и секущей плоскостью убирается, сечение штрихуется под 45° (ГОСТ 2.305)" hidden><input type="checkbox" id="drawingSection"> Разрез <input id="drawingSectionY" type="number" step="0.5" hidden>
          <select id="drawingSectionMode" title="Полный — главный вид целиком в разрезе; половинный — совмещение половины вида с половиной разреза; ступенчатый — две параллельные секущие плоскости с ломаным следом; местный — сечение только в круге области с волнистой границей (ГОСТ 2.305)" hidden>
            <option value="full">полный</option>
            <option value="half">половинный</option>
            <option value="stepped">ступенчатый</option>
            <option value="local">местный</option>
          </select>
          <input id="drawingSectionY2" type="number" step="0.5" title="Вторая секущая плоскость, мм" hidden>
          <input id="drawingSectionXBend" type="number" step="0.5" title="Абсцисса излома следа, мм" hidden>
          <input id="drawingSectionLocalX" type="number" step="0.5" title="Центр области местного разреза по горизонтали вида, мм" hidden>
          <input id="drawingSectionLocalY" type="number" step="0.5" title="Центр области по вертикали вида, мм" hidden>
          <input id="drawingSectionLocalR" type="number" step="0.5" min="0.5" title="Радиус области местного разреза, мм" hidden></label>
          <label class="opt"><input type="checkbox" id="drawingDetail"> Выносной элемент (ГОСТ 2.314)
            <select id="drawingDetailAnchor" title="Окрестность: центр детали или отверстие" hidden>
              <option value="0">центр детали</option>
            </select>
            <input id="drawingDetailR" type="number" step="1" min="3" max="60" value="12" title="Радиус области, мм" hidden>
            <select id="drawingDetailMult" title="Масштаб выносного элемента" hidden>
              <option value="2">2:1</option>
              <option value="4">4:1</option>
            </select></label>
          <label class="opt" title="Спецификация: таблица над штампом, упрощённая форма (ГОСТ 2.106); рабочее поле видов сжимается под таблицу, максимум 12 позиций"><input type="checkbox" id="drawingBom"> Спецификация (ГОСТ 2.106)</label>
          <label class="opt" title="Технические требования (ГОСТ 2.316): текстовая колонка над штампом, пункты с новой строки со сквозной нумерацией, максимум 12 пунктов"><input type="checkbox" id="drawingTech"> Техтребования (ГОСТ 2.316)</label>
        <input id="fileInput" type="file" accept=".json,application/json">
      </div>
    </header>
    <main class="workspace">
      <aside class="panel left">
        <h2>Режим</h2>
        <div class="btnrow">
          <button id="modeModel" class="active">3D модель</button>
          <button id="modeSketch">Эскиз</button>
          <button id="modeDrawing" title="Чертёж: главный вид + вид сверху + вид слева (ГОСТ 2.305), скрытые линии штрихом, основная надпись">Чертёж</button>
        </div>
        <div class="btnrow">
          <button id="addCut" disabled>+ Вырез</button>
          <button id="addSection" hidden>+ Сечение</button>
          <button id="addGuide" hidden title="Направляющая кривая лофта: ломаная в вертикальной плоскости; ведёт боковую поверхность между сечениями">+ Направляющая</button>
          <button id="addHole" disabled>+ Отверстие</button>
          <button id="addPattern" title="Массив отверстий или выреза: линейный (шаг dx/dy) или круговой (центр + угол)" disabled>+ Массив</button>
        </div>
        <div class="btnrow">
          <button id="opPrism" class="active">▭ Выдавливание</button>
          <button id="opRevolve">↻ Вращение</button>
          <button id="opLoft">◈ Лофт</button>
        </div>
        <h2>Инструменты эскиза</h2>
        <div class="btnrow">
          <button data-tool="select" class="active">Выбор</button>
          <button data-tool="line">Линия</button>
        </div>
        <div class="btnrow">
          <button data-tool="rect">Прямоугольник</button>
          <button data-tool="circle">Окружность</button>
          <button data-tool="arc">Дуга</button>
          <button data-tool="spline" title="Сплайн через точки: клики добавляют точки, Enter/двойной клик — завершить">Сплайн</button>
          <button data-tool="bspline" title="B-сплайн по контрольным точкам: кривая скользит по полигону (de Boor), проходит через первую и последнюю точки; Enter/двойной клик — завершить">B-сплайн</button>
          <label title="При завершении (Enter / двойной клик / правая кнопка) кривая замыкается в первую точку и образует контур"><input id="splineClosed" type="checkbox"> замкнуть</label>
          <button data-tool="superellipse" title="Суперэллипс |x/a|ⁿ+|y/b|ⁿ=1: первый клик — центр, второй — угол габарита; n=2 эллипс, n больше — к прямоугольнику">Суперэллипс</button>
          <label title="Показатель суперэллипса: 2 — эллипс, 4…8 — «скруглённый прямоугольник», 1 — ромб"><input id="seExponent" type="number" step="0.5" min="1" max="20" value="4" style="width:4.5em"> n</label>
          <button id="exportDxf" title="Экспорт активного эскиза в DXF (R12, мм)">DXF</button>
          <button id="importDxf" title="Импорт DXF в активный эскиз с переводом единиц в мм">Импорт DXF</button>
          <input id="dxfInput" type="file" accept=".dxf,application/dxf,image/vnd.dxf">
          <button id="importStep" title="Импорт тела STEP (OCCT)">Импорт STEP</button>
          <input id="stepInput" type="file" accept=".step,.stp,application/step">
          <button id="importIges" title="Импорт тела IGES (OCCT)">Импорт IGES</button>
          <input id="igesInput" type="file" accept=".iges,.igs,model/iges">
        </div>
        <h2>Кривая по формуле</h2>
        <div class="rowfield" title="Выражение от t: sin cos tan asin acos atan atan2 abs sqrt exp log ln log10 log2 sinh cosh tanh floor ceil round sign min max pow mod; константы pi, tau, e; ^ — степень">
          X(t) <input id="fcurveX" type="text" value="30*cos(t)" aria-label="Формула X(t)">
        </div>
        <div class="rowfield">
          Y(t) <input id="fcurveY" type="text" value="20*sin(t)" aria-label="Формула Y(t)">
        </div>
        <div class="rowfield">
          t от <input id="fcurveT0" type="text" value="0" aria-label="Начало параметра t">
          до <input id="fcurveT1" type="text" value="2*pi" aria-label="Конец параметра t">
        </div>
        <div class="rowfield">
          точек <input id="fcurveN" type="number" min="4" max="2000" step="1" value="48" aria-label="Число точек кривой">
          <label><input id="fcurveClosed" type="checkbox" checked> замкнуть</label>
          <button id="fcurveBuild" title="Сэмплы X(t), Y(t) → сплайн эскиза; замкнутая кривая образует контур">Построить</button>
        </div>
        <div class="btnrow mobile-sketch-actions" aria-label="Сенсорные действия эскиза">
          <button id="touchMulti" type="button" aria-pressed="false" title="Выбор нескольких объектов без клавиши Shift">Мультивыбор</button>
          <button id="touchFinish" type="button" title="Завершить цепочку или сплайн">Завершить</button>
          <button id="touchCancel" type="button" title="Отменить текущий инструмент">Отмена</button>
        </div>
        <h2>Ограничения и размеры</h2>
        <div class="btnrow">
          <button id="cDistance" disabled>Расстояние</button>
          <button id="cRadius" disabled>Радиус</button>
        </div>
        <div class="btnrow">
          <button id="cHoriz" disabled>Горизонталь</button>
          <button id="cVert" disabled>Вертикаль</button>
        </div>
        <div class="btnrow">
          <button id="cCoinc" disabled>Совпадение</button>
          <button id="cTangent" disabled>Касание</button>
        </div>
        <div class="btnrow">
          <button id="cParallel" disabled>Параллельность</button>
          <button id="cPerp" disabled>Перпендикуляр</button>
        </div>
        <div class="btnrow">
          <button id="cSymmetric" disabled>Симметрия</button>
          <button id="cEqual" title="Равенство длин двух линий или радиусов двух окружностей" disabled>Равенство</button>
        </div>
        <div class="btnrow">
          <button id="cMidpoint" title="Точка в середине линии" disabled>Середина</button>
          <button id="cAngle" title="Угол между двумя линиями (размер, градусы)" disabled>Угол</button>
        </div>
        <div class="btnrow">
          <button id="cFix" disabled>Закрепить</button>
          <button id="cDelete" disabled>Удалить ⌫</button>
        </div>
        <h2>Дерево модели</h2>
        <div id="tree"></div>
        <div class="status" id="status"></div>
      </aside>
      <section class="viewport" id="viewport">
        <div id="mobileStatus" class="mobile-status" role="status" aria-live="polite"></div>
        <div class="viewport-hint" id="hint"></div>
      </section>
      <aside class="panel right">
        <h2>Размеры</h2>
        <div class="dimlist" id="dims"></div>
        <h2>Операция</h2>
        <div class="rowfield" id="depthField">Глубина, мм <input id="depth" type="number" min="0.1" step="0.5" value="12"></div>
        <div class="rowfield" id="taperField" title="Конусность: боковые грани наклоняются внутрь на угол (draft); верхний контур смещается внутрь на глубина·tan(угла). Не совместима со скруглением/фаской и вырезами.">Конусность, ° <input id="taper" type="number" min="0" max="80" step="1" value="0"></div>
        <div class="rowfield" id="revolveField" hidden>Ось <select id="revolveAxis" aria-label="Ось вращения"><option value="y">Y</option><option value="x">X</option></select> Угол, ° <input id="revolveAngle" type="number" min="1" max="360" step="5" value="360"></div>
        <div class="rowfield" id="filletField" hidden title="Скругление всех рёбер (OCCT)">Скругление, мм <input id="fillet" type="number" min="0" step="0.5" value="0"></div>
        <button id="filletEdgesBtn" hidden title="Выбрать отдельные рёбра для скругления (клик по ребру в 3D-виде)">Выбрать рёбра</button>
        <button id="measureBtn" hidden title="Измерить расстояние между двумя вершинами детали (клики в 3D-виде, привязка к ближайшей вершине)">Измерить</button>
        <div class="rowfield" id="chamferField" hidden title="Фаска всех рёбер (OCCT); взаимоисключительно со скруглением">Фаска, мм <input id="chamfer" type="number" min="0" step="0.5" value="0"></div>
        <div class="rowfield" id="sectionZField" hidden title="Позиция сечения по высоте: между 0 и глубиной лофта">z сечения, мм <input id="sectionZ" type="number" min="0.1" step="0.5"></div>
        <div class="rowfield" id="guidePlaneField" hidden title="Плоскость направляющей: XZ ведёт координату x вершин, YZ — координату y. Вертикальная ось эскиза — высота детали (z).">Плоскость <select id="guidePlane" aria-label="Плоскость направляющей"><option value="xz">XZ (ведёт x)</option><option value="yz">YZ (ведёт y)</option></select></div>
        <div class="rowfield" id="cutDepthField" hidden title="0/пусто — вырез насквозь; &gt;0 — карманный вырез до этой глубины. При вращении — от плоскости эскиза в сторону материала (ось X → +z, ось Y → −z)">Глубина выреза, мм <input id="cutDepth" type="number" min="0" step="0.5" placeholder="сквозь"></div>
        <div id="holeField" hidden title="Отверстия: X/Y в мм, диаметр, глубина от верха (0/пусто — насквозь)">
          <div class="small muted" style="margin:2px 0">Отверстия (X, Y, Ø, глуб.)</div>
          <div id="holeList"></div>
        </div>
        <div id="patternField" hidden title="Массивы: источник (отверстие/вырез), тип, шаг или центр+угол, количество, пропуск экземпляров">
          <div class="small muted" style="margin:2px 0">Массивы</div>
          <div id="patternList"></div>
        </div>
        <div id="bomEditor" hidden title="Спецификация: позиции таблицы над штампом (максимум 12)">
          <div class="small muted" style="margin:2px 0">Спецификация (наименование, кол., прим.)</div>
          <div id="bomList"></div>
          <button id="bomAddRow" title="Добавить пустую позицию">+ позиция</button>
          <button id="bomAutoFill" title="Заполнить по модели: деталь, отверстия и резьбы (сгруппированы по диаметру/глубине)">Заполнить по модели</button>
        </div>
        <div id="techEditor" hidden title="Технические требования (ГОСТ 2.316): пункт — строка, нумерация сквозная (максимум 12 пунктов)">
          <div class="small muted" style="margin:2px 0">Техтребования (пункт — строка)</div>
          <div id="techList"></div>
          <button id="techAddItem" title="Добавить пустой пункт">+ пункт</button>
        </div>
        <h2>Материал</h2>
        <div class="rowfield">Материал <select id="material" aria-label="Материал"></select></div>
        <h2>Ограничения</h2>
        <div class="clist" id="constraints"></div>
        <h2>Инспектор</h2>
        <div id="readout" class="small"></div>
        <div class="small muted" id="kernelInfo" style="margin-top:8px"></div>
      </aside>
    </main>
    <nav class="mobile-tabs" aria-label="Панели на небольшом экране">
      <button id="mobileView" type="button" aria-pressed="true">Модель</button>
      <button id="mobileTools" type="button" aria-pressed="false">Инструменты</button>
      <button id="mobileProperties" type="button" aria-pressed="false">Параметры</button>
    </nav>
  </div>`;

const mobileWorkspace = el<HTMLElement>(".workspace");
for (const [id, panel] of [["mobileView", "view"], ["mobileTools", "tools"], ["mobileProperties", "properties"]] as const) {
  el<HTMLButtonElement>(`#${id}`).addEventListener("click", () => {
    mobileWorkspace.dataset.mobilePanel = panel;
    for (const other of ["mobileView", "mobileTools", "mobileProperties"]) {
      el<HTMLButtonElement>(`#${other}`).setAttribute("aria-pressed", String(other === id));
    }
  });
}

const viewport = el<HTMLElement>("#viewport");
const statusEl = el<HTMLElement>("#status");
const hintEl = el<HTMLElement>("#hint");
const treeEl = el<HTMLElement>("#tree");
const dimsEl = el<HTMLElement>("#dims");
const constraintsEl = el<HTMLElement>("#constraints");
const readoutEl = el<HTMLElement>("#readout");
const kernelInfoEl = el<HTMLElement>("#kernelInfo");
const depthInput = el<HTMLInputElement>("#depth");
const taperInput = el<HTMLInputElement>("#taper");
const taperField = el<HTMLDivElement>("#taperField");
const depthField = el<HTMLDivElement>("#depthField");
const revolveField = el<HTMLDivElement>("#revolveField");
const revolveAxis = el<HTMLSelectElement>("#revolveAxis");
const revolveAngle = el<HTMLInputElement>("#revolveAngle");
const filletField = el<HTMLDivElement>("#filletField");
const filletInput = el<HTMLInputElement>("#fillet");
const cutDepthField = el<HTMLDivElement>("#cutDepthField");
const cutDepthInput = el<HTMLInputElement>("#cutDepth");
const stlAsciiInput = el<HTMLInputElement>("#stlAscii");
const holeField = el<HTMLDivElement>("#holeField");
const holeList = el<HTMLDivElement>("#holeList");
const patternList = el<HTMLDivElement>("#patternList");
const patternField = el<HTMLDivElement>("#patternField");
const chamferField = el<HTMLDivElement>("#chamferField");
const chamferInput = el<HTMLInputElement>("#chamfer");
const opPrism = el<HTMLButtonElement>("#opPrism");
const opRevolve = el<HTMLButtonElement>("#opRevolve");
const opLoft = el<HTMLButtonElement>("#opLoft");
const fileInput = el<HTMLInputElement>("#fileInput");
const dxfInput = el<HTMLInputElement>("#dxfInput");
const stepInput = el<HTMLInputElement>("#stepInput");
const igesInput = el<HTMLInputElement>("#igesInput");
const materialSelect = el<HTMLSelectElement>("#material");
const undoBtn = el<HTMLButtonElement>("#undo");
const redoBtn = el<HTMLButtonElement>("#redo");
const historyLabel = el<HTMLElement>("#historyLabel");

function sel<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>(id);
  if (!node) throw new Error(`Element ${id} not found`);
  return node;
}
function el<T extends HTMLElement>(id: string): T {
  return sel<T>(id);
}

// ---------------------------------------------------------------------------
// Сцена Three.js
// ---------------------------------------------------------------------------

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d141e);
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
camera.up.set(0, 0, 1);
camera.position.set(145, -160, 125);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
viewport.appendChild(renderer.domElement);
/** База главного вида чертежа (сторона наблюдателя); по умолчанию — спереди. */
let drawingBaseView: BaseViewId = "front";
/** Изометрия (ГОСТ 2.317) четвёртым видом на чертеже; по умолчанию выключена. */
let drawingIsoEnabled = false;
/** Явный масштаб чертежа (ряд ГОСТ 2.302); null — авто-подбор по листу. */
let drawingScaleOverride: number | null = null;
let drawingRa = "";
/** Разрез А-А на главном виде; положение — по оси взгляда, null = середина. */
let drawingSectionOn = false;
let drawingBomOn = false;
let drawingBomRows: Array<{ name: string; qty: number; note: string }> = [];
let drawingTechOn = false;
let drawingTechItems: string[] = [];
let drawingSectionAt: number | null = null;
let drawingSectionMode: "full" | "half" | "stepped" | "local" = "full";
/** Вторая секущая плоскость и абсцисса излома ступенчатого разреза. */
let drawingSectionY2: number | null = null;
let drawingSectionXBend: number | null = null;
/** Местный разрез: центр и радиус круга области (uv главного вида). */
let drawingSectionLocalX: number | null = null;
let drawingSectionLocalY: number | null = null;
let drawingSectionLocalR: number | null = null;
/** Сколько отверстий в текущем чертеже (для статуса осевых линий). */
let drawingHolesCount = 0;
let drawingThreads: ThreadSpec[] = [];
/** Заметка о резьбе для статуса: «, резьба М8, М10» по уникальным обозначениям. */
const threadsNoteText = (): string =>
  drawingThreads.length > 0
    ? `, резьба ${[...new Set(drawingThreads.map(t => `М${t.nominal}${t.pitch ? `×${t.pitch}` : ""}`))].join(", ")}`
    : "";
/** Заметка о спецификации для статуса: «, спецификация (N поз.)». */
const bomNoteText = (): string =>
  drawingBomOn && drawingBomRows.length > 0
    ? `, спецификация (${Math.min(12, drawingBomRows.length)} поз.)`
    : "";
const techNoteText = (): string =>
  drawingTechOn && drawingTechItems.length > 0
    ? `, техтребования (${Math.min(12, drawingTechItems.length)} п.)`
    : "";
let drawingDetailOn = false;
/** 0 — центр детали, 1..N — окрестность отверстия N. */
let drawingDetailAnchor = 0;
let drawingDetailR = 12;
let drawingDetailMult = 2;
const drawingCanvas = document.createElement("canvas");
drawingCanvas.id = "drawingCanvas";
drawingCanvas.style.cssText = "position:absolute;inset:0;display:none;z-index:1";
viewport.appendChild(drawingCanvas);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(30, 20, 5);
scene.add(new THREE.HemisphereLight(0xdceaff, 0x40516a, 2));
const keyLight = new THREE.DirectionalLight(0xffffff, 2);
keyLight.position.set(-80, -100, 180);
scene.add(keyLight);
const grid = new THREE.GridHelper(300, 30, 0x47617e, 0x26384c);
grid.rotation.x = Math.PI / 2;
grid.position.z = -0.15;
scene.add(grid);
scene.add(new THREE.AxesHelper(45));

const solidGroup = new THREE.Group();
scene.add(solidGroup);
const sketchGroup = new THREE.Group();
scene.add(sketchGroup);

const solidMaterial = new THREE.MeshStandardMaterial({
  color: 0x5ca9df,
  metalness: 0.25,
  roughness: 0.4
});

// Геометрия эскиза (пересобирается при каждом решении)
let pointCloud: THREE.Points | null = null;
let edgeLines: THREE.LineSegments | null = null;

// Предпросмотр инструментов
const previewMaterial = new THREE.LineBasicMaterial({
  color: 0xffe066,
  depthTest: false,
  transparent: true,
  opacity: 0.95
});
const pointMaterial = new THREE.PointsMaterial({
  size: 8,
  sizeAttenuation: false,
  vertexColors: true,
  depthTest: false
});
const edgeMaterial = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false });
const previewLine = new THREE.Line(
  bufferGeometry(2),
  previewMaterial
);
const previewRect = new THREE.Line(bufferGeometry(5), previewMaterial);
const previewCircle = new THREE.LineLoop(bufferGeometry(64), previewMaterial);
const previewArc = new THREE.Line(bufferGeometry(64), previewMaterial);
const previewSpline = new THREE.Line(bufferGeometry(1024), previewMaterial);
const previewSuperellipse = new THREE.Line(bufferGeometry(256), previewMaterial);
previewLine.renderOrder = 20;
previewRect.renderOrder = 20;
previewCircle.renderOrder = 20;
previewSpline.renderOrder = 20;
previewSuperellipse.renderOrder = 20;
previewLine.visible = false;
previewRect.visible = false;
previewCircle.visible = false;
previewSpline.visible = false;
previewSuperellipse.visible = false;
sketchGroup.add(previewLine, previewRect, previewCircle, previewArc, previewSpline, previewSuperellipse);

function bufferGeometry(count: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  return geo;
}

// ---------------------------------------------------------------------------
// Состояние приложения
// ---------------------------------------------------------------------------

const kernel: CadKernel = createLocalKernel();
let sketchBase: Sketch = createSketch();
let sketchCut: Sketch | null = null;
/** Активный для редактирования эскиз: базовый (Эскиз 1) или вырез (Эскиз 2). */
let sketch: Sketch = sketchBase;
let editingCut = false;
/** Секции многосекционного лофта: эскиз + id узла (z хранится в параметрах узла). */
let sketchSections: Array<{ sketch: Sketch; nodeId: string }> = [];
let editingSectionIdx: number | null = null;
/** Направляющие лофта: эскиз ломаной (x→u, y→z) + id узла (plane в параметрах). */
let sketchGuides: Array<{ sketch: Sketch; nodeId: string }> = [];
let editingGuideIdx: number | null = null;
/** Режим выбора рёбер для скругления: клик по ребру в 3D-виде. */
let edgePickMode = false;

// Измерение расстояний между вершинами детали (клики в 3D-виде).
let measureMode = false;
let measureA: THREE.Vector3 | null = null;
let measureMarkers: THREE.Object3D[] = [];
const measureRaycaster = new THREE.Raycaster();

/** Габарит детали по осям — для масштаба маркеров. */
function measureMarkerSize(): number {
  if (!currentMeshData) return 0.5;
  const p = currentMeshData.positions;
  let m = 1e-9;
  for (let i = 0; i + 2 < p.length; i += 3) {
    m = Math.max(m, Math.abs(p[i]), Math.abs(p[i + 1]), Math.abs(p[i + 2]));
  }
  return Math.max(0.3, m * 0.012);
}

function clearMeasureMarkers(): void {
  for (const o of measureMarkers) scene.remove(o);
  measureMarkers = [];
  measureA = null;
}

function exitMeasureMode(): void {
  if (!measureMode) return;
  measureMode = false;
  clearMeasureMarkers();
  const btn = el<HTMLButtonElement>("#measureBtn");
  btn.classList.remove("active");
  btn.textContent = "Измерить";
  hintEl.textContent = modeHint("model");
}

function enterMeasureMode(): void {
  if (mode !== "model" || !currentMeshData) return;
  if (edgePickMode) exitEdgePickMode();
  measureMode = true;
  clearMeasureMarkers();
  const btn = el<HTMLButtonElement>("#measureBtn");
  btn.classList.add("active");
  btn.textContent = "Готово";
  hintEl.textContent =
    "Измерение: кликните две вершины детали — расстояние появится в статусе. «Готово» или ESC — выход.";
  setStatus("Измерение: укажите первую вершину.", "ok");
}

/** Пара точек: маркеры, отрезок и статус с расстоянием и приращениями. */
function applyMeasurePair(pa: THREE.Vector3, pb: THREE.Vector3): void {
  clearMeasureMarkers();
  const size = measureMarkerSize();
  const mk = (p: THREE.Vector3, color: number): THREE.Mesh => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(size, 12, 12),
      new THREE.MeshBasicMaterial({ color })
    );
    m.position.copy(p);
    scene.add(m);
    measureMarkers.push(m);
    return m;
  };
  mk(pa, 0xff9d9d);
  mk(pb, 0x9ce3bf);
  const lineGeo = new THREE.BufferGeometry().setFromPoints([pa.clone(), pb.clone()]);
  const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xffd479 }));
  scene.add(line);
  measureMarkers.push(line);
  const d = pa.distanceTo(pb);
  setStatus(
    `Расстояние: ${d.toFixed(2)} мм (ΔX ${(pb.x - pa.x).toFixed(2)}, ΔY ${(pb.y - pa.y).toFixed(2)}, ΔZ ${(pb.z - pa.z).toFixed(2)}).`,
    "ok"
  );
}

// Тестовый шов: пара точек без кликов по канвасу.
(window as unknown as { __measureTest?: (a: number[], b: number[]) => void }).__measureTest = (
  a: number[],
  b: number[]
) => {
  applyMeasurePair(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(b[0], b[1], b[2]));
};
/** Полилинии рёбер текущего тела (kernel.listBodyEdges) — для пикинга. */
let edgePolylinesCache: number[][][] = [];
let edgeOverlayGroup: THREE.Group | null = null;
let edgeSelectedGroup: THREE.Group | null = null;
const edgeRaycaster = new THREE.Raycaster();
let graph: FeatureGraph = createFeatureGraph();
let mode: "model" | "sketch" | "drawing" = "model";
let tool: "select" | "line" | "rect" | "circle" | "arc" | "spline" | "bspline" | "superellipse" = "select";
const selection = new Set<string>();
let lastSolve: SolveResult | null = null;
let solidMesh: THREE.Mesh | null = null;
let currentMeshData: MeshData | null = null;
/** Причина запрета 3D-экспорта, если построена только часть эскиза. */
let modelExportBlock: string | null = null;
let drawingDoc: DrawingDoc | null = null;
/** Кэш разобранного импорта: каждый rebuild заново не парсит STEP/IGES. */
let shapeImportCache: { src: string; format: string; mesh: MeshData } | null = null;

// Материалы (плотность, г/см³)
const MATERIALS: Record<string, { name: string; density: number }> = {
  PLA: { name: "PLA", density: 1.24 },
  ABS: { name: "ABS", density: 1.04 },
  PETG: { name: "PETG", density: 1.27 },
  PA: { name: "Полиамид", density: 1.15 },
  AL: { name: "Алюминий", density: 2.7 },
  STEEL: { name: "Сталь", density: 7.85 },
  COPPER: { name: "Медь", density: 8.96 },
  BRASS: { name: "Латунь", density: 8.5 },
  TITANIUM: { name: "Титан", density: 4.51 }
};
let material = "PLA";

// История (отмена/повтор): до 100 состояний
const HISTORY_LIMIT = 100;
let history: string[] = [];
let historyIndex = -1;
let restoring = false;

// Состояние инструментов
let chainStartId: string | null = null;
let lastChainId: string | null = null;
let rectFirst: { id: string; x: number; y: number } | null = null;
let circleCenterId: string | null = null;
let arcStartId: string | null = null;
let arcEndId: string | null = null;
/** Центр незавершённого суперэллипса (первый клик инструмента). */
let seCenterId: string | null = null;
/** Точки незавершённого сплайна (инструмент «Сплайн»). */
let splinePts: string[] = [];
/** true, пока активен инструмент «B-сплайн» — точки кликов считаются контрольными. */
let splineCtl = false;
/** Лимит опорных точек сплайна — буфер превью 1024 вершин не переполнить. */
const SPLINE_MAX_POINTS = 30;
let dragState: { id: string; moved: boolean; startX: number; startY: number } | null = null;
let touchMulti = false;
const activeSketchTouches = new Set<number>();
let pinchInProgress = false;
let downPos: { x: number; y: number } | null = null;
let cursorWorld: THREE.Vector3 | null = null;

let idSeq = 0;
function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}`;
}

const HINT_MODEL = "ЛКМ — вращение · колёсико — масштаб · ПКМ — перемещение";
const HINT_DRAWING = "Чертёж: три вида по ГОСТ 2.305, масштаб из ряда ГОСТ, основная надпись. ESC — вернуться к модели";
const HINT_SKETCH =
  "ЛКМ — выбор и создание · точки перетаскиваются · ПКМ/ESC — завершить цепочку · DEL — удалить";

function modeHint(which: "model" | "sketch" | "drawing"): string {
  if (!window.matchMedia("(pointer: coarse)").matches) return which === "model" ? HINT_MODEL : which === "drawing" ? HINT_DRAWING : HINT_SKETCH;
  if (which === "model") return "Один палец — вращение · два пальца — масштаб и перемещение";
  if (which === "drawing") return "Чертёж: для возврата нажмите «Инструменты» → «3D модель».";
  return "Касайтесь для построения и выбора · «Инструменты» → мультивыбор, завершение и отмена";
}

// ---------------------------------------------------------------------------
// Статус, дерево, панели
// ---------------------------------------------------------------------------

function setStatus(text: string, kind: "info" | "error" | "ok" = "info"): void {
  statusEl.textContent = text;
  const mobileStatus = el<HTMLElement>("#mobileStatus");
  mobileStatus.textContent = text;
  mobileStatus.classList.toggle("error", kind === "error");
  mobileStatus.classList.toggle("ok", kind === "ok");
  statusEl.classList.toggle("error", kind === "error");
  statusEl.classList.toggle("ok", kind === "ok");
}

// Android Storage Access Framework сообщает реальный итог, а не только открытие диалога.
window.addEventListener("mechcraft-save-result", event => {
  const result = (event as CustomEvent<unknown>).detail;
  if (result === "saved") setStatus("Файл сохранён на устройстве.", "ok");
  else if (result === "cancelled") setStatus("Сохранение отменено.");
  else if (result === "busy") setStatus("Сначала завершите предыдущее сохранение.", "error");
  else if (result === "error") setStatus("Не удалось сохранить файл на устройстве.", "error");
});

function baseGraph(): FeatureGraph {
  let g = createFeatureGraph();
  g = addFeature(g, {
    id: "sketch-1",
    kind: "sketch",
    label: "Эскиз 1",
    parameters: {},
    dependsOn: [],
    suppressed: false
  });
  g = addFeature(g, {
    id: "extrude-1",
    kind: "extrude",
    label: "Выдавливание",
    parameters: { depth: 12 },
    dependsOn: ["sketch-1"],
    suppressed: false
  });
  return g;
}

function extrudeDepth(): number {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const value = Number(node?.parameters.depth);
  return Number.isFinite(value) && value > 0 ? value : 12;
}

function filletParam(): number {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const raw = Number(node?.parameters.fillet ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** Индексы выбранных рёбер скругления из параметров узла ("0,4,8" → [0,4,8]). */
function filletEdgesParam(): number[] {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const raw = node?.parameters.filletEdges;
  if (typeof raw !== "string" || raw.trim() === "") return [];
  return raw
    .split(",")
    .map(t => Number(t.trim()))
    .filter(v => Number.isInteger(v) && v >= 0);
}

/**
 * Переменный радиус: радиусы выбранных рёбер ("2,1.5,4"), параллелен
 * filletEdgesParam(). Пустые/некорректные значения отбрасываются; длина
 * проверяется ядром при построении.
 */
function filletEdgeRadiiParam(): number[] {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const raw = node?.parameters.filletEdgeRadii;
  if (typeof raw !== "string" || raw.trim() === "") return [];
  return raw
    .split(",")
    .map(t => Number(t.trim()))
    .filter(v => Number.isFinite(v) && v > 0);
}

/** Снимает подсветку рёбер с 3D-вида. */
function disposeEdgeOverlay(): void {
  if (edgeOverlayGroup) {
    solidGroup.remove(edgeOverlayGroup);
    edgeOverlayGroup.traverse(obj => {
      const geo = (obj as THREE.Mesh).geometry;
      const mat = (obj as THREE.Mesh).material;
      geo?.dispose?.();
      (Array.isArray(mat) ? mat : [mat]).forEach(m => m?.dispose?.());
    });
    edgeOverlayGroup = null;
  }
  if (edgeSelectedGroup) {
    solidGroup.remove(edgeSelectedGroup);
    edgeSelectedGroup.traverse(obj => {
      const geo = (obj as THREE.Mesh).geometry;
      const mat = (obj as THREE.Mesh).material;
      geo?.dispose?.();
      (Array.isArray(mat) ? mat : [mat]).forEach(m => m?.dispose?.());
    });
    edgeSelectedGroup = null;
  }
}

/** Линии выбранных рёбер (оранжевая подсветка) поверх каркаса. */
function renderSelectedEdges(): void {
  if (edgeSelectedGroup) {
    solidGroup.remove(edgeSelectedGroup);
    edgeSelectedGroup = null;
  }
  const sel = new Set(filletEdgesParam());
  if (sel.size === 0 || edgePickMode === false) return;
  const group = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: 0xf97316 });
  edgePolylinesCache.forEach((poly, idx) => {
    if (!sel.has(idx)) return;
    const pts = poly.map(q => new THREE.Vector3(q[0], q[1], q[2]));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
  });
  edgeSelectedGroup = group;
  solidGroup.add(group);
}

/** Вход в режим выбора рёбер: строит каркас рёбер по текущему телу. */
function enterEdgePickMode(): void {
  if (edgePickMode) return;
  if (!currentMeshData) {
    setStatus("Выбор рёбер: сначала постройте тело.", "error");
    return;
  }
  if (!occtReady()) {
    setStatus("Выбор рёбер: OCCT-движок не загружен.", "error");
    return;
  }
  try {
    const { loops } = extractProfileLoops(sketchBase);
    const { specs: cutSpecs, loops: cutLoops } =
      currentOp() === "revolve" ? revolveCutArgs() : currentCuts();
    const baseLoops = currentOp() === "revolve" ? [...loops, ...throughHoleLoops()] : loops;
    edgePolylinesCache = kernel.listBodyEdges(baseLoops, cutLoops, extrudeDepth(), {
      ...(currentOp() === "revolve" ? { revolve: revolveParam() } : {}),
      ...(cutSpecs.length > 0 ? { cuts: cutSpecs } : {})
    });
  } catch (err) {
    setStatus(`Выбор рёбер: ${(err as Error).message}`, "error");
    return;
  }
  edgePickMode = true;
  disposeEdgeOverlay();
  edgeOverlayGroup = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: 0x22d3ee });
  for (const poly of edgePolylinesCache) {
    const pts = poly.map(q => new THREE.Vector3(q[0], q[1], q[2]));
    edgeOverlayGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
  }
  solidGroup.add(edgeOverlayGroup);
  renderSelectedEdges();
  renderAll();
  const sel = filletEdgesParam();
  setStatus(
    `Выбор рёбер: кликните ребро — радиус из поля «Скругление, мм» станет его радиусом; ${edgePolylinesCache.length} рёбер в теле, выбрано ${sel.length}. Кнопка «Готово» — выйти.`,
    "ok"
  );
}

/** Выход из режима выбора рёбер. */
function exitEdgePickMode(): void {
  if (!edgePickMode) return;
  edgePickMode = false;
  disposeEdgeOverlay();
  renderAll();
}

/** Конусность из узла выдавливания: 0 — вертикальные стенки (0..80°). */
function taperParam(): number {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const raw = Number(node?.parameters.taper ?? 0);
  return Number.isFinite(raw) && raw > 0 ? Math.min(80, raw) : 0;
}

/** Фаска из узла выдавливания: 0 — без фаски (взаимоисключительно со скруглением). */
function chamferParam(): number {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const raw = Number(node?.parameters.chamfer ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** Глубина карманного выреза из узла cut: 0 — сквозь (как раньше). */
function cutDepthParam(): number {
  const node = graph.nodes.find(n => n.kind === "cut");
  const raw = Number(node?.parameters.cutDepth ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** Параметры узла отверстия с валидацией (выбрасывает понятную ошибку). */
function holeParamsOf(node: { parameters: Record<string, number | string | boolean> }): {
  x: number;
  y: number;
  d: number;
  depth: number;
  threadNominal: number;
  threadPitch: number;
} {
  const x = Number(node.parameters.x ?? 0);
  const y = Number(node.parameters.y ?? 0);
  const d = Number(node.parameters.d ?? 0);
  const depth = Number(node.parameters.depth ?? 0);
  const threadNominal = Number(node.parameters.threadNominal ?? 0);
  const threadPitch = Number(node.parameters.threadPitch ?? 0);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Отверстие: X и Y — числа");
  }
  if (!Number.isFinite(d) || d <= 0) {
    throw new Error("Отверстие: диаметр должен быть больше 0");
  }
  if (!Number.isFinite(depth) || depth < 0) {
    throw new Error("Глубина выреза/отверстия: неотрицательное число (0 — сквозь)");
  }
  return {
    x,
    y,
    d,
    depth,
    threadNominal: Number.isFinite(threadNominal) && threadNominal >= 0 ? threadNominal : 0,
    threadPitch: Number.isFinite(threadPitch) && threadPitch >= 0 ? threadPitch : 0
  };
}

/** Источник массива: активное отверстие или вырез → петли и глубина. */
function resolvePatternSource(sourceId: string): { loops: PatternInstance["loop"][]; depth: number } | null {
  const src = graph.nodes.find(n => n.id === sourceId);
  if (!src || src.suppressed) return null;
  if (src.kind === "hole") {
    const hp = holeParamsOf(src);
    return { loops: [{ kind: "circle", center: [hp.x, hp.y], r: hp.d / 2 }], depth: hp.depth };
  }
  if (src.kind === "cut" && sketchCut) {
    return { loops: extractProfileLoops(sketchCut).loops, depth: cutDepthParam() };
  }
  return null;
}

/** Экземпляры всех активных массивов (без исходного №0). */
function patternInstancesAll(): PatternInstance[] {
  return expandPatternNodes(
    graph.nodes.filter(n => n.kind === "pattern" && !n.suppressed),
    resolvePatternSource
  );
}

function updatePatternParam(id: string, key: string, value: number | string): void {
  const node = graph.nodes.find(n => n.id === id && n.kind === "pattern");
  if (!node) return;
  graph = updateParameters(graph, node.id, { [key]: value });
  renderAll();
  rebuild();
}

function removePatternById(id: string): void {
  const res = removeFeature(graph, id);
  if (!res.removed) {
    setStatus(res.reason ?? "Нельзя удалить операцию", "error");
    return;
  }
  graph = res.graph;
  rebuild();
  setStatus("Массив удалён.", "ok");
}

/** Центр базового эскиза — позиция по умолчания для нового отверстия. */
function defaultHoleParams(index: number): { x: number; y: number; d: number; depth: number } {
  const pts = sketchBase.points;
  if (pts.length === 0) return { x: index * 12, y: 0, d: 8, depth: 0 };
  const xs = pts.map(p => p.x);
  const ys = pts.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const d = Math.max(2, Math.round(span * 0.2 * 10) / 10);
  // Новые отверстия сдвигаются вправо от центра, чтобы не накладываться.
  return { x: cx + index * (d + 6), y: cy, d, depth: 0 };
}


/**
 * Актуальные вырезы/отверстия: контуры выреза со своей глубиной + активные
 * узлы kind=hole окружностями своей глубины. loops — только контуры выреза
 * (для вращения, где отверстия не применяются).
 */
/**
 * Аргументы выреза для вращения: сквозные контуры выреза идут отдельным
 * списком (механизм профильных отверстий, работает и без OCCT), карманные
 * вырезы/отверстия/экземпляры массива — specs со своими глубинами.
 */
function revolveCutArgs(): { specs: CutSpec[]; loops: ProfileLoop[] } {
  const { specs, loops } = currentCuts();
  return {
    specs: specs.filter(sp => sp.depth > 0),
    loops: cutDepthParam() > 0 ? [] : loops
  };
}

function currentCuts(): { specs: CutSpec[]; loops: ProfileLoop[] } {
  const specs: CutSpec[] = [];
  const loops: ProfileLoop[] = [];
  const cutNode = graph.nodes.find(n => n.kind === "cut");
  if (cutNode && !cutNode.suppressed && sketchCut) {
    const cd = cutDepthParam();
    for (const l of extractProfileLoops(sketchCut).loops) {
      specs.push({ loop: l, depth: cd });
      loops.push(l);
    }
  }
  for (const h of graph.nodes.filter(n => n.kind === "hole" && !n.suppressed)) {
    const p = holeParamsOf(h);
    specs.push({ loop: { kind: "circle", center: [p.x, p.y], r: p.d / 2 }, depth: p.depth });
  }
  for (const inst of patternInstancesAll()) specs.push(inst);
  return { specs, loops };
}

/** Сквозь-отверстия (depth=0) — петли профиля: при вращении дают тор, как нарисованное отверстие. */
function throughHoleLoops(): ProfileLoop[] {
  const out: ProfileLoop[] = [];
  for (const h of graph.nodes.filter(n => n.kind === "hole" && !n.suppressed)) {
    const p = holeParamsOf(h);
    if (p.depth === 0) out.push({ kind: "circle", center: [p.x, p.y], r: p.d / 2 });
  }
  for (const inst of patternInstancesAll()) {
    if (inst.depth === 0 && inst.loop.kind === "circle") out.push(inst.loop);
  }
  return out;
}

let holeListSignature = "";
/** Список отверстий в панели: перерисовка при смене состава, иначе — синхрон значений. */
function renderHoleList(): void {
  const refs = graph.nodes.filter(n => n.kind === "hole");
  const sig = refs.map(n => n.id).join("|");
  if (sig !== holeListSignature) {
    holeListSignature = sig;
    holeList.innerHTML = refs
      .map((n, i) => {
        const hp = holeParamsOf(n);
        const rnd = (v: number) => String(Math.round(v * 1000) / 1000);
        return `<div class="rowfield" data-hrow="${n.id}">
          <span class="muted" style="min-width:26px">№${i + 1}</span>
          X <input data-hid="${n.id}" data-hk="x" type="number" step="0.5" value="${rnd(hp.x)}" aria-label="X отверстия ${i + 1}">
          Y <input data-hid="${n.id}" data-hk="y" type="number" step="0.5" value="${rnd(hp.y)}" aria-label="Y отверстия ${i + 1}">
          Ø <input data-hid="${n.id}" data-hk="d" type="number" min="0.1" step="0.5" value="${hp.d}" aria-label="Диаметр отверстия ${i + 1}">
          гл <input data-hid="${n.id}" data-hk="depth" type="number" min="0" step="0.5" placeholder="сквозь" value="${hp.depth > 0 ? hp.depth : ""}" aria-label="Глубина отверстия ${i + 1}">
          Резьба <select data-hsel="${n.id}" aria-label="Резьба отверстия ${i + 1}" title="Метрическая резьба ГОСТ 2.311: тонкие линии номинала и обозначение «М…» на чертеже; диаметр отверстия должен быть меньше номинала (сверло под резьбу)"><option value="0">—</option><option value="4">М4</option><option value="5">М5</option><option value="6">М6</option><option value="8">М8</option><option value="10">М10</option><option value="12">М12</option><option value="16">М16</option><option value="20">М20</option></select>
          <button data-holedel="${n.id}" title="Удалить отверстие" style="border:0;background:none;cursor:pointer;color:inherit">✕</button>
        </div>`;
      })
      .join("");
    return;
  }
  for (const n of refs) {
    const hp = holeParamsOf(n);
    const vals: Record<string, string> = {
      x: String(Math.round(hp.x * 1000) / 1000),
      y: String(Math.round(hp.y * 1000) / 1000),
      d: String(hp.d),
      depth: hp.depth > 0 ? String(hp.depth) : "",
    };
    for (const key of ["x", "y", "d", "depth"]) {
      const inp = holeList.querySelector<HTMLInputElement>(`input[data-hid="${n.id}"][data-hk="${key}"]`);
      if (inp && document.activeElement !== inp) inp.value = vals[key];
    }
    const tsel = holeList.querySelector<HTMLSelectElement>(`select[data-hsel="${n.id}"]`);
    if (tsel && tsel.value !== String(hp.threadNominal)) tsel.value = String(hp.threadNominal);
  }
}

let patternListSignature = "";
/** Список массивов в панели: перерисовка при смене состава, иначе — синхрон значений. */
function renderPatternList(): void {
  const refs = graph.nodes.filter(n => n.kind === "pattern");
  const sig = refs.map(n => n.id).join("|");
  if (sig !== patternListSignature) {
    patternListSignature = sig;
    const sources = graph.nodes.filter(
      n => (n.kind === "hole" || n.kind === "cut") && !n.suppressed
    );
    patternList.innerHTML = refs
      .map(n => {
        const p = patternParamsOf(n);
        const num = (v: number) => String(Math.round(v * 1000) / 1000);
        const linearFields = `
          dx <input data-pid="${n.id}" data-pk="dx" type="number" step="0.5" value="${num(p.dx)}" aria-label="Шаг X массива">
          dy <input data-pid="${n.id}" data-pk="dy" type="number" step="0.5" value="${num(p.dy)}" aria-label="Шаг Y массива">`;
        const circFields = `
          cx <input data-pid="${n.id}" data-pk="cx" type="number" step="0.5" value="${num(p.cx)}" aria-label="Центр массива X">
          cy <input data-pid="${n.id}" data-pk="cy" type="number" step="0.5" value="${num(p.cy)}" aria-label="Центр массива Y">
          ∠ <input data-pid="${n.id}" data-pk="angleDeg" type="number" step="1" value="${num(p.angleDeg)}" aria-label="Шаг угла массива, градусов">`;
        const fields = p.kind === "circular" ? circFields : linearFields;
        return `<div class="rowfield" data-prow="${n.id}">
          <select data-pid="${n.id}" data-pk="source" aria-label="Источник массива">
            ${sources.map(m => `<option value="${m.id}"${m.id === p.source ? " selected" : ""}>${m.label}</option>`).join("")}
          </select>
          <select data-pid="${n.id}" data-pk="kind" aria-label="Тип массива">
            <option value="linear"${p.kind === "linear" ? " selected" : ""}>линейный</option>
            <option value="circular"${p.kind === "circular" ? " selected" : ""}>круговой</option>
          </select>
          ${fields}
          N <input data-pid="${n.id}" data-pk="count" type="number" min="2" max="200" step="1" value="${p.count}" aria-label="Количество экземпляров массива">
          ⌀№ <input data-pid="${n.id}" data-pk="skip" type="text" value="${p.skip.join(",")}" placeholder="пропуск" aria-label="Пропускаемые номера экземпляров через запятую">
          <button data-patdel="${n.id}" title="Удалить массив" style="border:0;background:none;cursor:pointer;color:inherit">✕</button>
        </div>`;
      })
      .join("");
    return;
  }
  for (const n of refs) {
    const p = patternParamsOf(n);
    const vals: Record<string, string> = {
      dx: String(Math.round(p.dx * 1000) / 1000),
      dy: String(Math.round(p.dy * 1000) / 1000),
      cx: String(Math.round(p.cx * 1000) / 1000),
      cy: String(Math.round(p.cy * 1000) / 1000),
      angleDeg: String(Math.round(p.angleDeg * 1000) / 1000),
      count: String(p.count),
      skip: p.skip.join(",")
    };
    for (const key of Object.keys(vals)) {
      const inp = patternList.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-pid="${n.id}"][data-pk="${key}"]`);
      if (inp && document.activeElement !== inp) inp.value = vals[key];
    }
  }
}

function syncDepthInput(): void {
  depthInput.value = String(extrudeDepth());
}

/** Переключает редактируемый эскиз: базовый (Эскиз 1), вырез (Эскиз 2), сечение или направляющая. */
function setActiveSketch(cut: boolean, sectionIdx: number | null = null, guideIdx: number | null = null): void {
  editingCut = cut && sketchCut !== null;
  editingSectionIdx = cut || sectionIdx === null || !sketchSections[sectionIdx] ? null : sectionIdx;
  editingGuideIdx =
    cut || sectionIdx !== null || guideIdx === null || !sketchGuides[guideIdx] ? null : guideIdx;
  sketch =
    editingCut && sketchCut
      ? sketchCut
      : editingSectionIdx !== null
        ? sketchSections[editingSectionIdx].sketch
        : editingGuideIdx !== null
          ? sketchGuides[editingGuideIdx].sketch
          : sketchBase;
  selection.clear();
  dimsSignature = "";
  cancelLiveGhost();
  syncVisibility();
  renderAll();
}

/** z сечения из параметров его узла. */
function sectionZOf(nodeId: string): number {
  const node = graph.nodes.find(n => n.id === nodeId);
  return Number(node?.parameters.z ?? 0);
}

/** Секции лофта с найденными узлами графа. */
function activeSections(): Array<{
  e: { sketch: Sketch; nodeId: string };
  node: FeatureNode;
}> {
  const out: Array<{ e: { sketch: Sketch; nodeId: string }; node: FeatureNode }> = [];
  for (const e of sketchSections) {
    const node = graph.nodes.find(n => n.id === e.nodeId);
    if (node) out.push({ e, node });
  }
  return out;
}

/**
 * Ломаная направляющей из эскиза: цепочка отрезков по совпадению концов
 * (0.01 мм), точки сортируются по высоте z (эскизная y). Эскизная x — u
 * (ведёт x при плоскости XZ или y при YZ).
 */
function guideFromSketch(sk: Sketch): Array<[number, number]> {
  if (
    sk.circles.length > 0 ||
    (sk.arcs?.length ?? 0) > 0 ||
    (sk.splines?.length ?? 0) > 0 ||
    (sk.superellipses?.length ?? 0) > 0
  ) {
    throw new Error("Направляющая — только ломаная из отрезков; окружности/дуги/сплайны уберите из эскиза направляющей");
  }
  if (sk.lines.length === 0) {
    throw new Error("Направляющая пуста — нарисуйте ломаную отрезками от z=0 до z=глубины");
  }
  const eps = 1e-3;
  type Seg = { a: [number, number]; b: [number, number] };
  const pmap = new Map(sk.points.map(q => [q.id, q]));
  const segs: Seg[] = sk.lines.map(l => {
    const pa = pmap.get(l.a);
    const pb = pmap.get(l.b);
    if (!pa || !pb) {
      throw new Error("Направляющая: у отрезка нет концов — перерисуйте ломаную");
    }
    return {
      a: [pa.x, pa.y] as [number, number],
      b: [pb.x, pb.y] as [number, number]
    };
  });
  const chain: Array<[number, number]> = [segs[0].a];
  let cur = segs[0].b;
  const used = new Set<number>([0]);
  while (used.size < segs.length) {
    let found = -1;
    let nextA: [number, number] | null = null;
    for (let i = 0; i < segs.length; i++) {
      if (used.has(i)) continue;
      if (Math.hypot(segs[i].a[0] - cur[0], segs[i].a[1] - cur[1]) < eps) {
        found = i;
        nextA = segs[i].b;
        break;
      }
      if (Math.hypot(segs[i].b[0] - cur[0], segs[i].b[1] - cur[1]) < eps) {
        found = i;
        nextA = segs[i].a;
        break;
      }
    }
    if (found < 0) {
      throw new Error("Ломаная направляющей разорвана — соедините отрезки общими концами");
    }
    used.add(found);
    chain.push(cur);
    cur = nextA as [number, number];
  }
  chain.push(cur);
  const pts = chain
    .map(q => [q[0], q[1]] as [number, number])
    .sort((p, q) => p[1] - q[1]);
  for (let i = 1; i < pts.length; i++) {
    if (Math.abs(pts[i][1] - pts[i - 1][1]) < 1e-9) {
      throw new Error("Направляющая: две точки на одной высоте z — наклоните ломаную");
    }
  }
  return pts;
}

/** Направляющие лофта из активных (не подавленных) узлов kind="guide". */
function currentLoftGuides(): LoftGuide[] {
  const out: LoftGuide[] = [];
  for (const e of sketchGuides) {
    const node = graph.nodes.find(n => n.id === e.nodeId);
    if (!node || node.suppressed) continue;
    const plane = node.parameters.plane === "yz" ? "yz" : "xz";
    out.push({ plane, points: guideFromSketch(e.sketch) });
  }
  return out;
}

function entityLabel(id: string): string {
  const pi = sketch.points.findIndex(p => p.id === id);
  if (pi >= 0) return `Точка ${pi + 1}`;
  const li = sketch.lines.findIndex(l => l.id === id);
  if (li >= 0) return `Линия ${li + 1}`;
  const ci = sketch.circles.findIndex(c => c.id === id);
  if (ci >= 0) return `Окружность ${ci + 1}`;
  const ai = (sketch.arcs ?? []).findIndex(a => a.id === id);
  if (ai >= 0) return `Дуга ${ai + 1}`;
  const si = (sketch.splines ?? []).findIndex(s => s.id === id);
  if (si >= 0) return `Сплайн ${si + 1}`;
  const sei = (sketch.superellipses ?? []).findIndex(s => s.id === id);
  if (sei >= 0) return `Суперэллипс ${sei + 1}`;
  return id;
}

function constraintLabel(c: SketchConstraint): string {
  switch (c.type) {
    case "coincident": return `Совпадение · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "horizontal": return `Горизонталь · ${entityLabel(c.targets[0])}`;
    case "vertical": return `Вертикаль · ${entityLabel(c.targets[0])}`;
    case "tangent": return `Касание · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "parallel": return `Параллельность · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "perpendicular": return `Перпендикулярность · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "symmetric": return `Симметрия · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])} отн. ${entityLabel(c.targets[2])}`;
    case "equal": return `Равенство · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "midpoint": return `Середина · ${entityLabel(c.targets[0])} на ${entityLabel(c.targets[1])}`;
    case "angle": return `Угол · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "distance": return `Расстояние · ${entityLabel(c.targets[0])}–${entityLabel(c.targets[1])}`;
    case "radius": return `Радиус · ${entityLabel(c.targets[0])}`;
  }
}

function renderTree(): void {
  const opNow = currentOp();
  const rvNow = revolveParam();
  const baseLines = sketchBase.lines.length;
  const baseCircles = sketchBase.circles.length;
  const baseArcs = (sketchBase.arcs ?? []).length;
  const baseSplines = (sketchBase.splines ?? []).length;
  const baseSes = (sketchBase.superellipses ?? []).length;
  const cutLines = sketchCut?.lines.length ?? 0;
  const cutCircles = sketchCut?.circles.length ?? 0;
  const cutArcs = (sketchCut?.arcs ?? []).length;
  const cutSplines = (sketchCut?.splines ?? []).length;
  const cutSes = (sketchCut?.superellipses ?? []).length;
  const sketchSummary = (lines: number, circles: number, arcs: number, splines: number, ses = 0): string =>
    `${lines} лин · ${circles} окр${arcs ? ` · ${arcs} дуг` : ""}${splines ? ` · ${splines} ${pluralRu(splines, "сплайн", "сплайна", "сплайнов")}` : ""}${ses ? ` · ${ses} ${pluralRu(ses, "суперэллипс", "суперэллипса", "суперэллипсов")}` : ""}`;
  const hasSolid = currentMeshData !== null;
  const moveButtons = (id: string): string => `
      <button class="treemove" data-move="${id}:-1" title="Поднять шаг выше по истории">↑</button>
      <button class="treemove" data-move="${id}:1" title="Опустить шаг ниже по истории">↓</button>`;
  // Шаги рендерятся в порядке истории (порядок массива графа задаёт порядок
  // оценки независимых шагов); ↑/↓ переставляют шаг, moveFeature не даст
  // нарушить связи зависимостей.
  const stepRows = graph.nodes
    .filter(n => n.kind !== "sketch")
    .map(n => {
      if (n.kind === "extrude" || n.kind === "body") {
        return `
    <div class="treeitem ${mode === "model" ? "active" : ""}${n.suppressed ? " muted" : ""}" data-node="model">
      <span>${opNow === "revolve" ? `🧱 Вращение ${rvNow.angleDeg}°` : "🧱 Выдавливание"}</span>
      <span class="muted">${opNow === "revolve" ? `ось ${rvNow.axis}` : hasSolid ? `${extrudeDepth()} мм` : "—"}</span>
      <button class="treemute" data-suppress="extrude" title="Подавить/включить выдавливание">${n.suppressed ? "○" : "●"}</button>
    </div>`;
      }
      if (n.kind === "cut") {
        if (!sketchCut) return "";
        const loftMode = currentOp() === "loft";
        return `
    <div class="treeitem ${mode === "sketch" && editingCut ? "active" : ""}" data-node="sketch-cut">
      <span>${loftMode ? "✏️ Эскиз 2 · верхний профиль" : "✏️ Эскиз 2 · вырез"}</span>
      <span class="muted">${sketchSummary(cutLines, cutCircles, cutArcs, cutSplines, cutSes)}</span>
    </div>
    <div class="treeitem${n.suppressed ? " muted" : ""}" data-node="cut">
      <span>${loftMode ? "◈" : "✂️"} ${n.label}${loftMode ? " (верхний профиль)" : (() => {
        const cd = Number(n.parameters.cutDepth ?? 0);
        return cd > 0 ? ` (карманный ${cd} мм)` : " (сквозь)";
      })()}</span>
      ${moveButtons(n.id)}
      <button class="treemute" data-suppress="cut" title="Подавить/включить вырез">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="cut" title="Удалить вырез">✕</button>
    </div>`;
      }
      if (n.kind === "section") {
        const entry = sketchSections.find(e => e.nodeId === n.id);
        if (!entry) return "";
        const secIdx = sketchSections.indexOf(entry);
        const z = sectionZOf(n.id);
        const active = mode === "sketch" && editingSectionIdx === secIdx;
        const filled =
          entry.sketch.lines.length +
          entry.sketch.circles.length +
          (entry.sketch.arcs?.length ?? 0) +
          (entry.sketch.splines?.length ?? 0) +
          (entry.sketch.superellipses?.length ?? 0);
        return `
    <div class="treeitem ${active ? "active" : ""}" data-node="section-edit:${secIdx}">
      <span>✏️ ${n.label}</span>
      <span class="muted">${filled > 0 ? `${filled} элементов` : "пусто"}</span>
    </div>
    <div class="treeitem${n.suppressed ? " muted" : ""}" data-node="section-op:${secIdx}">
      <span>◈ ${n.label} · z=${z} мм</span>
      ${moveButtons(n.id)}
      <button class="treemute" data-suppress="section:${n.id}" title="Подавить/включить сечение">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="section:${n.id}" title="Удалить сечение">✕</button>
    </div>`;
      }
      if (n.kind === "guide") {
        const entry = sketchGuides.find(e => e.nodeId === n.id);
        if (!entry) return "";
        const gIdx = sketchGuides.indexOf(entry);
        const active = mode === "sketch" && editingGuideIdx === gIdx;
        const filled =
          entry.sketch.lines.length +
          entry.sketch.circles.length +
          (entry.sketch.arcs?.length ?? 0) +
          (entry.sketch.splines?.length ?? 0) +
          (entry.sketch.superellipses?.length ?? 0);
        return `
    <div class="treeitem ${active ? "active" : ""}" data-node="guide-edit:${gIdx}">
      <span>✏️ ${n.label}</span>
      <span class="muted">${filled > 0 ? `${filled} элементов` : "пусто"}</span>
    </div>
    <div class="treeitem${n.suppressed ? " muted" : ""}" data-node="guide-op:${gIdx}">
      <span>∿ ${n.label} · ${n.parameters.plane === "yz" ? "YZ" : "XZ"}</span>
      ${moveButtons(n.id)}
      <button class="treemute" data-suppress="guide:${n.id}" title="Подавить/включить направляющую">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="guide:${n.id}" title="Удалить направляющую">✕</button>
    </div>`;
      }
      if (n.kind === "hole") {
        const hp = holeParamsOf(n);
        return `<div class="treeitem${n.suppressed ? " muted" : ""}" data-node="hole">
      <span>⚙️ ${n.label} <span class="muted">Ø${hp.d}${hp.depth > 0 ? ` ×${hp.depth}` : " сквозь"}</span></span>
      ${moveButtons(n.id)}
      <button class="treemute" data-suppress="hole:${n.id}" title="Подавить/включить отверстие">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="hole:${n.id}" title="Удалить отверстие">✕</button>
    </div>`;
      }
      if (n.kind === "pattern") {
        const pp = patternParamsOf(n);
        const srcNode = graph.nodes.find(m => m.id === pp.source);
        const kindLabel =
          pp.kind === "circular"
            ? `круговой ∠${pp.angleDeg}° отн. (${pp.cx}, ${pp.cy})`
            : `линейный dx${pp.dx} dy${pp.dy}`;
        return `<div class="treeitem${n.suppressed ? " muted" : ""}" data-node="pattern">
      <span>⛶ ${n.label} <span class="muted">${kindLabel} ×${pp.count} ← ${srcNode?.label ?? "?"}</span></span>
      ${moveButtons(n.id)}
      <button class="treemute" data-suppress="pattern:${n.id}" title="Подавить/включить массив">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="pattern:${n.id}" title="Удалить массив">✕</button>
    </div>`;
      }
      if (n.kind === "import") {
        return `<div class="treeitem${n.suppressed ? " muted" : ""}" data-node="import">
      <span>📥 Импорт ${String(n.parameters.format) === "iges" ? "IGES" : "STEP"}</span>
      <button class="treemute" data-suppress="import" title="Подавить/включить импорт">${n.suppressed ? "○" : "●"}</button>
      <button class="treeremove" data-remove="import" title="Удалить импорт">✕</button>
    </div>`;
      }
      return "";
    })
    .join("");
  treeEl.innerHTML = `
    <div class="treeitem ${mode === "sketch" && !editingCut ? "active" : ""}" data-node="sketch">
      <span>✏️ Эскиз 1</span>
      <span class="muted">${sketchSummary(baseLines, baseCircles, baseArcs, baseSplines, baseSes)}</span>
    </div>${stepRows}`;
  treeEl.querySelectorAll<HTMLElement>(".treeitem").forEach(item => {
    item.addEventListener("click", () => {
      const node = item.dataset.node;
      if (node === "sketch") {
        setActiveSketch(false);
        setMode("sketch");
      } else if (node === "sketch-cut") {
        setActiveSketch(true);
        setMode("sketch");
      } else if (node && node.startsWith("section-edit:")) {
        const idx = Number(node.slice("section-edit:".length));
        setActiveSketch(false, idx);
        setMode("sketch");
      } else if (node && node.startsWith("guide-edit:")) {
        const idx = Number(node.slice("guide-edit:".length));
        setActiveSketch(false, null, idx);
        setMode("sketch");
      } else if (node === "import") {
        setMode("model");
      } else setMode("model");
    });
  });
  treeEl.querySelectorAll<HTMLButtonElement>(".treeremove").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      if (btn.dataset.remove === "import") {
        const imp = graph.nodes.find(n => n.kind === "import");
        if (!imp) return;
        const resImp = removeFeature(graph, imp.id);
        if (!resImp.removed) {
          setStatus(resImp.reason ?? "Нельзя удалить операцию", "error");
          return;
        }
        graph = resImp.graph;
        shapeImportCache = null;
        rebuild();
        setStatus("Импорт удалён — тело строится из эскиза.", "ok");
        return;
      }
      const removeRaw = btn.dataset.remove ?? "";
      if (removeRaw.startsWith("pattern")) {
        const sep = removeRaw.indexOf(":");
        const pid =
          sep >= 0 ? removeRaw.slice(sep + 1) : graph.nodes.find(n => n.kind === "pattern")?.id;
        if (pid) removePatternById(pid);
        return;
      }
      if (removeRaw.startsWith("hole")) {
        const sep = removeRaw.indexOf(":");
        const holeId =
          sep >= 0 ? removeRaw.slice(sep + 1) : graph.nodes.find(n => n.kind === "hole")?.id;
        if (holeId) removeHoleById(holeId);
        return;
      }
      const removeRaw2 = btn.dataset.remove ?? "";
      if (removeRaw2.startsWith("guide:")) {
        const nodeId = removeRaw2.slice("guide:".length);
        const entryIdx = sketchGuides.findIndex(e => e.nodeId === nodeId);
        const node = graph.nodes.find(n => n.id === nodeId);
        if (!node || entryIdx < 0) return;
        const res = removeFeature(graph, nodeId);
        if (!res.removed) {
          setStatus(res.reason ?? "Нельзя удалить операцию", "error");
          return;
        }
        graph = res.graph;
        sketchGuides.splice(entryIdx, 1);
        if (editingGuideIdx !== null) setActiveSketch(false);
        rebuild();
        setStatus("Направляющая удалена.", "ok");
        return;
      }
      if (removeRaw2.startsWith("section:")) {
        const nodeId = removeRaw2.slice("section:".length);
        const entryIdx = sketchSections.findIndex(e => e.nodeId === nodeId);
        const node = graph.nodes.find(n => n.id === nodeId);
        if (!node || entryIdx < 0) return;
        const res = removeFeature(graph, nodeId);
        if (!res.removed) {
          setStatus(res.reason ?? "Нельзя удалить операцию", "error");
          return;
        }
        graph = res.graph;
        sketchSections.splice(entryIdx, 1);
        if (editingSectionIdx !== null) setActiveSketch(false);
        rebuild();
        setStatus("Сечение удалено.", "ok");
        return;
      }
      if (btn.dataset.remove !== "cut") return;
      const cutNode = graph.nodes.find(n => n.kind === "cut");
      if (!cutNode) return;
      const res = removeFeature(graph, cutNode.id);
      if (!res.removed) {
        setStatus(res.reason ?? "Нельзя удалить операцию", "error");
        return;
      }
      graph = res.graph;
      sketchCut = null;
      setActiveSketch(false);
      rebuild();
      setStatus("Вырез удалён.", "ok");
    });
  });
  treeEl.querySelectorAll<HTMLButtonElement>(".treemute").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const suppressRaw = btn.dataset.suppress ?? "";
      const sep = suppressRaw.indexOf(":");
      const kind = sep >= 0 ? suppressRaw.slice(0, sep) : suppressRaw;
      const targetId = sep >= 0 ? suppressRaw.slice(sep + 1) : "";
      const node = targetId
        ? graph.nodes.find(n => n.id === targetId)
        : graph.nodes.find(n => n.kind === kind || (kind === "extrude" && n.kind === "body"));
      if (!node) return;
      const willSuppress = !node.suppressed;
      graph = suppressFeature(graph, node.id, willSuppress);
      renderAll();
      rebuild();
      if (kind === "cut" && willSuppress) {
        setStatus("Вырез подавлен — тело без вычитания.", "ok");
      } else if (kind === "hole" && willSuppress) {
        setStatus("Отверстие подавлено — тело без отверстия.", "ok");
      } else if (kind === "pattern" && willSuppress) {
        setStatus("Массив подавлен — экземпляры убраны.", "ok");
      } else if (kind === "pattern" && !willSuppress) {
        setStatus("Массив включён.", "ok");
      } else if (kind === "import" && willSuppress) {
        setStatus("Импорт подавлен — тело строится из эскиза.", "ok");
      } else if (kind === "import" && !willSuppress) {
        shapeImportCache = null;
      }
    });
  });
  treeEl.querySelectorAll<HTMLButtonElement>(".treemove").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const moveRaw = btn.dataset.move ?? "";
      const sep = moveRaw.lastIndexOf(":");
      const id = sep >= 0 ? moveRaw.slice(0, sep) : moveRaw;
      const offset = moveRaw.slice(sep + 1) === "1" ? 1 : -1;
      const curIdx = graph.nodes.findIndex(n => n.id === id);
      const res = moveFeatureTo(graph, id, curIdx + offset);
      if (!res.moved) {
        setStatus(res.reason ?? "Шаг нельзя переставить.", "error");
        return;
      }
      graph = res.graph;
      renderAll();
      rebuild();
      const label = graph.nodes.find(n => n.id === id)?.label ?? id;
      setStatus(`Шаг «${label}» переставлен — порядок истории обновлён (оценка независимых шагов идёт в этом порядке).`, "ok");
    });
  });
}

let dimsSignature = "";
function renderDims(force = false): void {
  const dims = sketch.constraints.filter(
    c => c.type === "distance" || c.type === "radius" || c.type === "angle"
  );
  const signature = dims.map(d => d.id).join("|");
  if (force || signature !== dimsSignature) {
    dimsSignature = signature;
    if (dims.length === 0) {
      dimsEl.innerHTML =
        '<div class="empty-hint">Нет размеров. Выделите две точки → «Расстояние» или окружность → «Радиус».</div>';
      return;
    }
    let dCount = 0;
    let rCount = 0;
    let aCount = 0;
    dimsEl.innerHTML = dims
      .map(d => {
        const isAngle = d.type === "angle";
        const label = isAngle
          ? `∠${++aCount}`
          : d.type === "distance"
            ? `D${++dCount}`
            : `R${++rCount}`;
        return `<div class="dimrow">
          <span class="dlabel">${label}</span>
          <input type="number" step="0.1" ${isAngle ? 'min="0.1" max="359.9"' : 'min="0.1"'} value="${d.value ?? 1}" data-did="${d.id}">
          <span class="dunit">${isAngle ? "°" : "мм"}</span>
        </div>`;
      })
      .join("");
    dimsEl.querySelectorAll<HTMLInputElement>("input[data-did]").forEach(input => {
      input.addEventListener("input", () => {
        const value = Number(input.value);
        if (setConstraintValue(sketch, input.dataset.did ?? "", value)) {
          rebuild();
        }
      });
    });
    return;
  }
  // Обновить значения без пересборки DOM (не ломаем фокус ввода)
  dimsEl.querySelectorAll<HTMLInputElement>("input[data-did]").forEach(input => {
    const c = sketch.constraints.find(k => k.id === input.dataset.did);
    if (c && document.activeElement !== input) input.value = String(c.value ?? "");
  });
}

function renderConstraints(): void {
  const geo = sketch.constraints.filter(
    c => c.type !== "distance" && c.type !== "radius"
  );
  if (geo.length === 0) {
    constraintsEl.innerHTML =
      '<div class="empty-hint">Нет ограничений. Выделите объекты и примените кнопки слева.</div>';
    return;
  }
  constraintsEl.innerHTML = geo
    .map(
      c => `<div class="crow">
        <span>${constraintLabel(c)}</span>
        <button data-kid="${c.id}" title="Убрать ограничение">✕</button>
      </div>`
    )
    .join("");
  constraintsEl.querySelectorAll<HTMLButtonElement>("button[data-kid]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (removeConstraint(sketch, btn.dataset.kid ?? "")) {
        renderConstraints();
        rebuild();
      }
    });
  });
}

function renderReadout(): void {
  const lines: string[] = [];
  if (currentMeshData) {
    const m = kernel.measure(currentMeshData);
    const sx = m.bbox.max[0] - m.bbox.min[0];
    const sy = m.bbox.max[1] - m.bbox.min[1];
    const sz = m.bbox.max[2] - m.bbox.min[2];
    lines.push(`Габарит: ${sx.toFixed(1)} × ${sy.toFixed(1)} × ${sz.toFixed(1)} мм`);
    lines.push(`Объём: ${m.volume.toFixed(1)} мм³`);
    const mat = MATERIALS[material] ?? MATERIALS.PLA;
    lines.push(`Масса (${mat.name}): ${((m.volume / 1000) * mat.density).toFixed(2)} г`);
    if (graph.nodes.some(n => n.kind === "import" && !n.suppressed)) {
      lines.push("⚠ Масса условная: один материал для всей импортированной геометрии.");
    }
    lines.push(`Площадь: ${m.area.toFixed(1)} мм²`);
  } else {
    lines.push("Тело не построено.");
  }
  if (lastSolve) {
    lines.push(
      lastSolve.dof === 0
        ? "Эскиз полностью определён (0 свобод)"
        : `Свободных степеней: ${lastSolve.dof}`
    );
    lines.push(`Итераций решателя: ${lastSolve.iterations}`);
  }
  readoutEl.innerHTML = lines.join("<br>");
}

function currentOp(): "prism" | "revolve" | "loft" {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const op = node?.parameters.operation;
  return op === "revolve" ? "revolve" : op === "loft" ? "loft" : "prism";
}

function revolveParam(): { axis: "x" | "y"; angleDeg: number } {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  const axis = node?.parameters.revolveAxis === "x" ? "x" : "y";
  const raw = Number(node?.parameters.revolveAngle ?? 360);
  const angleDeg = Number.isFinite(raw) && raw > 0 && raw <= 360 ? raw : 360;
  return { axis, angleDeg };
}

function syncOpControls(): void {
  const op = currentOp();
  depthField.hidden = op !== "prism" && op !== "loft";
  revolveField.hidden = op !== "revolve";
  opPrism.classList.toggle("active", op === "prism");
  opRevolve.classList.toggle("active", op === "revolve");
  opLoft.classList.toggle("active", op === "loft");
  const inModel = mode === "model";
  opPrism.disabled = !inModel || op === "prism";
  opRevolve.disabled = !inModel || op === "revolve";
  opLoft.disabled = !inModel || op === "loft";
  opRevolve.title = "Вращение профиля вокруг оси эскиза";
  opLoft.title = "Лофт: переход от профиля Эскиза 1 к профилю Эскиза 2; возможны сечения и направляющие";
  el<HTMLButtonElement>("#addCut").textContent = op === "loft" ? "+ Верхний профиль" : "+ Вырез";
  const filletEdgesBtn = el<HTMLButtonElement>("#filletEdgesBtn");
  filletEdgesBtn.hidden = filletField.hidden;
  filletEdgesBtn.disabled = !inModel || currentMeshData === null;
  filletEdgesBtn.textContent = edgePickMode ? "Готово" : "Выбрать рёбра";
  filletEdgesBtn.classList.toggle("active", edgePickMode);
  const measureBtn = el<HTMLButtonElement>("#measureBtn");
  measureBtn.hidden = !inModel || currentMeshData === null;
  if (!measureMode && (measureBtn.classList.contains("active") || measureBtn.textContent !== "Измерить")) {
    measureBtn.classList.remove("active");
    measureBtn.textContent = "Измерить";
  }
  const addSectionBtn = el<HTMLButtonElement>("#addSection");
  addSectionBtn.hidden = op !== "loft" || sketchSections.length >= 8;
  addSectionBtn.disabled = !inModel || op !== "loft";
  addSectionBtn.title = "Добавить промежуточное сечение лофта со своей z-позицией";
  const addGuideBtn = el<HTMLButtonElement>("#addGuide");
  addGuideBtn.hidden = op !== "loft";
  addGuideBtn.disabled = !inModel || op !== "loft";
  addGuideBtn.title = "Направляющая кривая лофта: ломаная в вертикальной плоскости (XZ или YZ); ведёт боковую поверхность между нижним и верхним сечениями";
  const guidePlaneField = el<HTMLDivElement>("#guidePlaneField");
  guidePlaneField.hidden = !(mode === "sketch" && editingGuideIdx !== null);
  if (editingGuideIdx !== null) {
    const gEntry = sketchGuides[editingGuideIdx];
    const gNode = gEntry ? graph.nodes.find(n => n.id === gEntry.nodeId) : null;
    el<HTMLSelectElement>("#guidePlane").value = gNode?.parameters.plane === "yz" ? "yz" : "xz";
  }
  const sectionZField = el<HTMLDivElement>("#sectionZField");
  sectionZField.hidden = !(mode === "sketch" && editingSectionIdx !== null);
  if (mode === "sketch" && editingSectionIdx !== null) {
    const entry = sketchSections[editingSectionIdx];
    const node = entry ? graph.nodes.find(n => n.id === entry.nodeId) : null;
    if (node) el<HTMLInputElement>("#sectionZ").value = String(sectionZOf(node.id));
  }
  const rv = revolveParam();
  revolveAxis.value = rv.axis;
  revolveAngle.value = String(rv.angleDeg);
  filletField.hidden = (op !== "prism" && op !== "revolve") || !occtReady();
  if (document.activeElement !== filletInput) {
    filletInput.value = String(filletParam());
  }
  chamferField.hidden = (op !== "prism" && op !== "revolve") || !occtReady();
  if (document.activeElement !== chamferInput) {
    chamferInput.value = String(chamferParam());
  }
  const hasCut = graph.nodes.some(n => n.kind === "cut");
  cutDepthField.hidden = !inModel || !(op === "prism" || op === "revolve") || !hasCut;
  if (document.activeElement !== cutDepthInput) {
    const cd = cutDepthParam();
    cutDepthInput.value = cd > 0 ? String(cd) : "";
  }
  taperField.hidden = !inModel || op !== "prism" || hasCut;
  if (document.activeElement !== taperInput) {
    taperInput.value = String(taperParam());
  }
  const holeRefs = graph.nodes.filter(n => n.kind === "hole");
  const holeOp = op === "prism" || op === "revolve";
  holeField.hidden = !inModel || !holeOp || holeRefs.length === 0;
  if (holeRefs.length > 0) renderHoleList();
  const patternRefs = graph.nodes.filter(n => n.kind === "pattern");
  patternField.hidden = !inModel || !holeOp || patternRefs.length === 0;
  if (patternRefs.length > 0) renderPatternList();
}

function updateActionButtons(): void {
  const points = [...selection].filter(id => findPoint(sketch, id));
  const lines = [...selection].filter(id => findLine(sketch, id));
  const circles = [...selection].filter(id => findCircle(sketch, id));
  const inSketch = mode === "sketch";
  const on = (id: string, active: boolean) => {
    el<HTMLButtonElement>(id).disabled = !inSketch || !active;
  };
  on("#cDistance", points.length === 2);
  const arcsSel = [...selection].filter(id => (sketch.arcs ?? []).some(a => a.id === id));
  on("#cRadius", selection.size === 1 && circles.length + arcsSel.length === 1);
  on("#cHoriz", lines.length >= 1);
  on("#cVert", lines.length >= 1);
  on("#cCoinc", points.length === 2);
  on("#cTangent", lines.length === 1 && circles.length === 1 && selection.size === 2);
  el<HTMLButtonElement>("#drawingDxf").disabled = mode !== "drawing" || drawingDoc === null;
  el<HTMLButtonElement>("#drawingPdf").disabled = mode !== "drawing" || drawingDoc === null;
  el<HTMLElement>("#drawingBaseField").hidden = mode !== "drawing";
  el<HTMLElement>("#drawingIsoField").hidden = mode !== "drawing";
  el<HTMLElement>("#drawingScaleField").hidden = mode !== "drawing";
  el<HTMLElement>("#drawingRaField").hidden = mode !== "drawing";
  el<HTMLElement>("#drawingSectionField").hidden = mode !== "drawing";
  const sectionBox = el<HTMLInputElement>("#drawingSection");
  const sectionY = el<HTMLInputElement>("#drawingSectionY");
  if (sectionBox.checked !== drawingSectionOn) sectionBox.checked = drawingSectionOn;
  const bomBox = el<HTMLInputElement>("#drawingBom");
  if (bomBox.checked !== drawingBomOn) bomBox.checked = drawingBomOn;
  bomEditor.hidden = mode !== "drawing" || !drawingBomOn;
  const techBox = el<HTMLInputElement>("#drawingTech");
  if (techBox.checked !== drawingTechOn) techBox.checked = drawingTechOn;
  techEditor.hidden = mode !== "drawing" || !drawingTechOn;
  sectionY.hidden = !drawingSectionOn;
  const sectionMode = el<HTMLSelectElement>("#drawingSectionMode");
  sectionMode.hidden = !drawingSectionOn;
  if (sectionMode.value !== drawingSectionMode) sectionMode.value = drawingSectionMode;
  if (drawingSectionOn && drawingDoc?.sectionRange) {
    const [r0, r1] = drawingDoc.sectionRange;
    const lo = Number(r0.toFixed(1));
    const hi = Number(r1.toFixed(1));
    if (sectionY.min !== String(lo)) sectionY.min = String(lo);
    if (sectionY.max !== String(hi)) sectionY.max = String(hi);
    const cur = drawingSectionAt ?? drawingSectionMid();
    if (sectionY.value === "" || Math.abs(Number(sectionY.value) - cur) > 0.05) {
      sectionY.value = cur.toFixed(1);
    }
  }
  const detailBox = el<HTMLInputElement>("#drawingDetail");
  if (detailBox.checked !== drawingDetailOn) detailBox.checked = drawingDetailOn;
  const detailAnchorSel = el<HTMLSelectElement>("#drawingDetailAnchor");
  // Опции «отверстие N» пересобираются при смене числа отверстий.
  const optCount = detailAnchorSel.options.length;
  if (optCount !== drawingHolesCount + 1) {
    detailAnchorSel.innerHTML = "";
    const o0 = document.createElement("option");
    o0.value = "0";
    o0.textContent = "центр детали";
    detailAnchorSel.appendChild(o0);
    for (let i = 1; i <= drawingHolesCount; i++) {
      const oi = document.createElement("option");
      oi.value = String(i);
      oi.textContent = `отверстие ${i}`;
      detailAnchorSel.appendChild(oi);
    }
    if (drawingDetailAnchor > drawingHolesCount) drawingDetailAnchor = 0;
  }
  if (detailAnchorSel.value !== String(drawingDetailAnchor)) detailAnchorSel.value = String(drawingDetailAnchor);
  detailAnchorSel.hidden = !drawingDetailOn;
  const detailR = el<HTMLInputElement>("#drawingDetailR");
  detailR.hidden = !drawingDetailOn;
  if (detailR.value === "" || Math.abs(Number(detailR.value) - drawingDetailR) > 0.05) detailR.value = String(drawingDetailR);
  const detailMultSel = el<HTMLSelectElement>("#drawingDetailMult");
  detailMultSel.hidden = !drawingDetailOn;
  if (detailMultSel.value !== String(drawingDetailMult)) detailMultSel.value = String(drawingDetailMult);
  const sectionY2 = el<HTMLInputElement>("#drawingSectionY2");
  const sectionXB = el<HTMLInputElement>("#drawingSectionXBend");
  const steppedUi = drawingSectionOn && drawingSectionMode === "stepped";
  sectionY2.hidden = !steppedUi;
  sectionXB.hidden = !steppedUi;
  if (steppedUi && drawingDoc?.sectionRange) {
    const y2v = drawingSectionY2 ?? drawingSectionMid2();
    if (sectionY2.value === "" || Math.abs(Number(sectionY2.value) - y2v) > 0.05) sectionY2.value = y2v.toFixed(1);
    if (drawingDoc?.sectionRangeX) {
      const [x0, x1] = drawingDoc.sectionRangeX;
      const xbV = drawingSectionXBend ?? drawingSectionBendMid();
      if (sectionXB.value === "" || Math.abs(Number(sectionXB.value) - xbV) > 0.05) sectionXB.value = xbV.toFixed(1);
      if (sectionXB.min !== x0.toFixed(1)) sectionXB.min = x0.toFixed(1);
      if (sectionXB.max !== x1.toFixed(1)) sectionXB.max = x1.toFixed(1);
    }
  }
  const localX = el<HTMLInputElement>("#drawingSectionLocalX");
  const localY = el<HTMLInputElement>("#drawingSectionLocalY");
  const localR = el<HTMLInputElement>("#drawingSectionLocalR");
  const localUi = drawingSectionOn && drawingSectionMode === "local";
  localX.hidden = !localUi;
  localY.hidden = !localUi;
  localR.hidden = !localUi;
  if (localUi && drawingDoc?.sectionRangeX && drawingDoc?.sectionRangeZ) {
    const [lx0, lx1] = drawingDoc.sectionRangeX;
    const [lz0, lz1] = drawingDoc.sectionRangeZ;
    const cxv = drawingSectionLocalX ?? drawingSectionBendMid();
    const cyv = drawingSectionLocalY ?? drawingSectionLocalMidZ();
    const rv = drawingSectionLocalR ?? drawingSectionLocalRad();
    if (localX.value === "" || Math.abs(Number(localX.value) - cxv) > 0.05) localX.value = cxv.toFixed(1);
    if (localY.value === "" || Math.abs(Number(localY.value) - cyv) > 0.05) localY.value = cyv.toFixed(1);
    if (localR.value === "" || Math.abs(Number(localR.value) - rv) > 0.05) localR.value = rv.toFixed(1);
    if (localX.min !== lx0.toFixed(1)) localX.min = lx0.toFixed(1);
    if (localX.max !== lx1.toFixed(1)) localX.max = lx1.toFixed(1);
    if (localY.min !== lz0.toFixed(1)) localY.min = lz0.toFixed(1);
    if (localY.max !== lz1.toFixed(1)) localY.max = lz1.toFixed(1);
    const rMax = Math.max(0.5, Math.min(cxv - lx0, lx1 - cxv, cyv - lz0, lz1 - cyv));
    if (localR.max !== rMax.toFixed(1)) localR.max = rMax.toFixed(1);
  }
  const scaleSel = el<HTMLSelectElement>("#drawingScale");
  const scaleVal = drawingScaleOverride === null ? "auto" : String(drawingScaleOverride);
  if (scaleSel.value !== scaleVal) scaleSel.value = scaleVal;
  const raSel = el<HTMLSelectElement>("#drawingRa");
  if (raSel.value !== drawingRa) raSel.value = drawingRa;
  const baseSel = el<HTMLSelectElement>("#drawingBase");
  if (baseSel.value !== drawingBaseView) baseSel.value = drawingBaseView;
  const isoBox = el<HTMLInputElement>("#drawingIso");
  if (isoBox.checked !== drawingIsoEnabled) isoBox.checked = drawingIsoEnabled;
  on("#cParallel", lines.length === 2 && selection.size === 2);
  on("#cPerp", lines.length === 2 && selection.size === 2);
  on("#cSymmetric", points.length === 2 && lines.length === 1 && selection.size === 3);
  on("#cEqual", (lines.length === 2 || circles.length === 2) && selection.size === 2);
  on("#cMidpoint", points.length === 1 && lines.length === 1 && selection.size === 2);
  on("#cAngle", lines.length === 2 && selection.size === 2);
  on("#cFix", points.length >= 1);
  on("#cDelete", selection.size >= 1);
  document.querySelectorAll<HTMLButtonElement>("button[data-tool]").forEach(btn => {
    btn.disabled = !inSketch;
    btn.classList.toggle("active", btn.dataset.tool === tool && inSketch);
  });
  el<HTMLButtonElement>("#modeModel").classList.toggle("active", mode === "model");
  el<HTMLButtonElement>("#modeSketch").classList.toggle("active", mode === "sketch");
  el<HTMLButtonElement>("#modeDrawing").classList.toggle("active", mode === "drawing");
  el<HTMLButtonElement>("#addCut").disabled = mode !== "model" || sketchCut !== null;
  const opHole = currentOp();
  el<HTMLButtonElement>("#addHole").disabled =
    mode !== "model" || (opHole !== "prism" && opHole !== "revolve");
  el<HTMLButtonElement>("#addPattern").disabled =
    mode !== "model" || (opHole !== "prism" && opHole !== "revolve");
  syncOpControls();
}

function renderAll(): void {
  renderTree();
  renderDims(true);
  renderConstraints();
  updateActionButtons();
  updateOverlay();
}

// ---------------------------------------------------------------------------
// Отрисовка эскиза
// ---------------------------------------------------------------------------

function disposeObj(obj: THREE.Points | THREE.LineSegments | null): void {
  if (!obj) return;
  obj.geometry.dispose();
  sketchGroup.remove(obj);
}

function updateOverlay(): void {
  disposeObj(pointCloud);
  disposeObj(edgeLines);

  const points = sketch.points;
  const pPos = new Float32Array(points.length * 3);
  const pCol = new Float32Array(points.length * 3);
  points.forEach((p, i) => {
    pPos[i * 3] = p.x;
    pPos[i * 3 + 1] = p.y;
    pPos[i * 3 + 2] = 0;
    const selected = selection.has(p.id);
    const c = selected
      ? [1.0, 0.88, 0.4]
      : p.fixed
        ? [1.0, 0.7, 0.33]
        : [0.62, 0.85, 1.0];
    pCol[i * 3] = c[0];
    pCol[i * 3 + 1] = c[1];
    pCol[i * 3 + 2] = c[2];
  });
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  pointCloud = new THREE.Points(pGeo, pointMaterial);
  pointCloud.renderOrder = 11;
  sketchGroup.add(pointCloud);

  const segs: Array<{ a: [number, number]; b: [number, number]; color: [number, number, number] }> = [];
  const colorOf = (id: string, base: [number, number, number]): [number, number, number] =>
    selection.has(id) ? [1.0, 0.88, 0.4] : base;
  for (const line of sketch.lines) {
    const pa = findPoint(sketch, line.a);
    const pb = findPoint(sketch, line.b);
    if (!pa || !pb) continue;
    segs.push({ a: [pa.x, pa.y], b: [pb.x, pb.y], color: colorOf(line.id, [0.35, 0.72, 1.0]) });
  }
  const SEG = 64;
  for (const circle of sketch.circles) {
    const center = findPoint(sketch, circle.center);
    if (!center || circle.r <= 0) continue;
    const color = colorOf(circle.id, [0.5, 0.88, 0.76]);
    for (let i = 0; i < SEG; i++) {
      const a1 = (i / SEG) * Math.PI * 2;
      const a2 = ((i + 1) / SEG) * Math.PI * 2;
      segs.push({
        a: [center.x + circle.r * Math.cos(a1), center.y + circle.r * Math.sin(a1)],
        b: [center.x + circle.r * Math.cos(a2), center.y + circle.r * Math.sin(a2)],
        color
      });
    }
  }
  for (const arc of sketch.arcs ?? []) {
    const pa = findPoint(sketch, arc.a);
    const pm = findPoint(sketch, arc.m);
    const pb = findPoint(sketch, arc.b);
    if (!pa || !pm || !pb) continue;
    const poly = arcPolyline([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y]);
    if (!poly) continue;
    const color = colorOf(arc.id, [1.0, 0.72, 0.4]);
    for (let i = 0; i + 1 < poly.length; i++) {
      segs.push({ a: poly[i], b: poly[i + 1], color });
    }
  }
  for (const spline of sketch.splines ?? []) {
    const coords: Array<[number, number]> = [];
    for (const pid of spline.points) {
      const p = findPoint(sketch, pid);
      if (!p) {
        coords.length = 0;
        break;
      }
      coords.push([p.x, p.y]);
    }
    if (spline.mode === "control") {
      if (coords.length < 4) continue;
      const polyCtl = splineControlPolyline(coords, spline.closed === true);
      if (!polyCtl) continue;
      const colorCtl = colorOf(spline.id, [0.9, 0.6, 0.95]);
      for (let i = 0; i + 1 < polyCtl.length; i++) {
        segs.push({ a: polyCtl[i], b: polyCtl[i + 1], color: colorCtl });
      }
      continue;
    }
    if (coords.length < 3) continue;
    const poly = splinePolyline(coords, spline.closed === true);
    if (!poly) continue;
    const color = colorOf(spline.id, [0.9, 0.6, 0.95]);
    for (let i = 0; i + 1 < poly.length; i++) {
      segs.push({ a: poly[i], b: poly[i + 1], color });
    }
  }
  for (const se of sketch.superellipses ?? []) {
    const center = findPoint(sketch, se.center);
    if (!center || !(se.a > 0) || !(se.b > 0) || !(se.n > 0)) continue;
    const poly = superellipsePolyline(center.x, center.y, se.a, se.b, se.n);
    if (!poly) continue;
    const color = colorOf(se.id, [0.45, 0.85, 0.95]);
    for (let i = 0; i + 1 < poly.length; i++) {
      segs.push({ a: poly[i], b: poly[i + 1], color });
    }
  }
  // Призрак привязки направляющей: колонны по вершинам нижнего сечения
  // (та же полигонизация, что в проверке старта loftGuidesToSections) и
  // уровни z=0 / z=depth. Рисуется тусклым серо-голубым, отличным от
  // цветов геометрии эскиза.
  let ghostColumns = 0;
  if (editingGuideIdx !== null && currentOp() === "loft") {
    try {
      const { loops: baseLoops } = extractProfileLoops(sketchBase);
      const guideEntry = sketchGuides[editingGuideIdx];
      const guideNode = guideEntry
        ? graph.nodes.find(n => n.id === guideEntry.nodeId)
        : undefined;
      const gPlane = guideNode?.parameters.plane === "yz" ? "yz" : "xz";
      if (baseLoops.length > 0 && guideEntry) {
        const cols = profileGuideColumns(baseLoops[0], gPlane);
        if (cols.us.length > 0) {
          const depth = extrudeDepth();
          const pad = Math.max(2, (cols.umax - cols.umin) * 0.05);
          const ghost: [number, number, number] = [0.42, 0.5, 0.62];
          for (const u of cols.us) {
            segs.push({ a: [u, 0], b: [u, depth], color: ghost });
          }
          segs.push({ a: [cols.umin - pad, 0], b: [cols.umax + pad, 0], color: ghost });
          segs.push({ a: [cols.umin - pad, depth], b: [cols.umax + pad, depth], color: ghost });
          ghostColumns = cols.us.length;
        }
      }
    } catch {
      // Призрак — подсказка, а не обязательный слой: пустой/невалидный
      // нижний профиль не должен ломать редактирование направляющей.
    }
  }

  const ePos = new Float32Array(segs.length * 6);
  const eCol = new Float32Array(segs.length * 6);
  segs.forEach((s, i) => {
    ePos.set([s.a[0], s.a[1], 0, s.b[0], s.b[1], 0], i * 6);
    eCol.set([...s.color, ...s.color], i * 6);
  });
  const eGeo = new THREE.BufferGeometry();
  eGeo.setAttribute("position", new THREE.BufferAttribute(ePos, 3));
  eGeo.setAttribute("color", new THREE.BufferAttribute(eCol, 3));
  edgeLines = new THREE.LineSegments(eGeo, edgeMaterial);
  edgeLines.renderOrder = 10;
  sketchGroup.add(edgeLines);
  // Тестируемый шов: число колонн привязки видно из DOM (data-ghost-columns).
  if (ghostColumns > 0) {
    renderer.domElement.dataset.ghostColumns = String(ghostColumns);
  } else {
    delete renderer.domElement.dataset.ghostColumns;
  }
}

// ---------------------------------------------------------------------------
// Геометрия камеры и экранные преобразования
// ---------------------------------------------------------------------------

function resize(): void {
  const width = Math.max(1, viewport.clientWidth);
  const height = Math.max(1, viewport.clientHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}
new ResizeObserver(resize).observe(viewport);
new ResizeObserver(() => {
  if (mode === "drawing") renderDrawingCanvas();
}).observe(viewport);
resize();

function screenPos(e: PointerEvent | MouseEvent): { x: number; y: number } {
  const rect = renderer.domElement.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function projectToScreen(x: number, y: number, z = 0): { x: number; y: number } {
  const v = new THREE.Vector3(x, y, z).project(camera);
  const rect = renderer.domElement.getBoundingClientRect();
  return { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height };
}

function unprojectToPlane(sx: number, sy: number): THREE.Vector3 | null {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector3(
    (sx / rect.width) * 2 - 1,
    -(sy / rect.height) * 2 + 1,
    0.5
  ).unproject(camera);
  const dir = ndc.sub(camera.position).normalize();
  if (Math.abs(dir.z) < 1e-9) return null;
  const t = -camera.position.z / dir.z;
  if (t < 0) return null;
  return camera.position.clone().add(dir.multiplyScalar(t));
}

const PICK_POINT_PX = 11;
const PICK_EDGE_PX = 7;

function pickPoint(sx: number, sy: number, excludeId?: string): string | null {
  let best: string | null = null;
  let bestDist = PICK_POINT_PX;
  for (const p of sketch.points) {
    if (p.id === excludeId) continue;
    const s = projectToScreen(p.x, p.y);
    const d = Math.hypot(s.x - sx, s.y - sy);
    if (d < bestDist) {
      bestDist = d;
      best = p.id;
    }
  }
  return best;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pickEntity(sx: number, sy: number): string | null {
  const pointHit = pickPoint(sx, sy);
  if (pointHit) return pointHit;
  for (const line of sketch.lines) {
    const pa = findPoint(sketch, line.a);
    const pb = findPoint(sketch, line.b);
    if (!pa || !pb) continue;
    const a = projectToScreen(pa.x, pa.y);
    const b = projectToScreen(pb.x, pb.y);
    if (distToSegment(sx, sy, a.x, a.y, b.x, b.y) < PICK_EDGE_PX) return line.id;
  }
  for (const circle of sketch.circles) {
    const center = findPoint(sketch, circle.center);
    if (!center || circle.r <= 0) continue;
    const c = projectToScreen(center.x, center.y);
    const edge = projectToScreen(center.x + circle.r, center.y);
    const rPx = Math.hypot(edge.x - c.x, edge.y - c.y);
    const d = Math.hypot(sx - c.x, sy - c.y);
    if (Math.abs(d - rPx) < PICK_EDGE_PX) return circle.id;
  }
  for (const arc of sketch.arcs ?? []) {
    const pa = findPoint(sketch, arc.a);
    const pm = findPoint(sketch, arc.m);
    const pb = findPoint(sketch, arc.b);
    if (!pa || !pm || !pb) continue;
    const poly = arcPolyline([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y]);
    if (!poly) continue;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a1 = projectToScreen(poly[i][0], poly[i][1]);
      const b1 = projectToScreen(poly[i + 1][0], poly[i + 1][1]);
      if (distToSegment(sx, sy, a1.x, a1.y, b1.x, b1.y) < PICK_EDGE_PX) return arc.id;
    }
  }
  for (const spline of sketch.splines ?? []) {
    const coords: Array<[number, number]> = [];
    for (const pid of spline.points) {
      const p = findPoint(sketch, pid);
      if (!p) {
        coords.length = 0;
        break;
      }
      coords.push([p.x, p.y]);
    }
    if (spline.mode === "control") {
      if (coords.length < 4) continue;
      const polyCtl = splineControlPolyline(coords, spline.closed === true);
      if (!polyCtl) continue;
      for (let i = 0; i + 1 < polyCtl.length; i++) {
        const a1 = projectToScreen(polyCtl[i][0], polyCtl[i][1]);
        const b1 = projectToScreen(polyCtl[i + 1][0], polyCtl[i + 1][1]);
        if (distToSegment(sx, sy, a1.x, a1.y, b1.x, b1.y) < PICK_EDGE_PX) return spline.id;
      }
      continue;
    }
    if (coords.length < 3) continue;
    const poly = splinePolyline(coords, spline.closed === true);
    if (!poly) continue;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a1 = projectToScreen(poly[i][0], poly[i][1]);
      const b1 = projectToScreen(poly[i + 1][0], poly[i + 1][1]);
      if (distToSegment(sx, sy, a1.x, a1.y, b1.x, b1.y) < PICK_EDGE_PX) return spline.id;
    }
  }
  for (const se of sketch.superellipses ?? []) {
    const center = findPoint(sketch, se.center);
    if (!center || !(se.a > 0) || !(se.b > 0) || !(se.n > 0)) continue;
    const poly = superellipsePolyline(center.x, center.y, se.a, se.b, se.n);
    if (!poly) continue;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a1 = projectToScreen(poly[i][0], poly[i][1]);
      const b1 = projectToScreen(poly[i + 1][0], poly[i + 1][1]);
      if (distToSegment(sx, sy, a1.x, a1.y, b1.x, b1.y) < PICK_EDGE_PX) return se.id;
    }
  }
  return null;
}

function fitModelView(): void {
  let box: THREE.Box3;
  if (solidMesh) {
    box = new THREE.Box3().setFromObject(solidMesh);
  } else {
    box = new THREE.Box3(new THREE.Vector3(-20, -20, 0), new THREE.Vector3(80, 60, 30));
  }
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const m = Math.max(size.x, size.y, size.z, 20);
  camera.up.set(0, 0, 1);
  camera.position.copy(center).add(new THREE.Vector3(m * 1.7, -m * 1.9, m * 1.55));
  camera.near = Math.max(0.01, m / 1000);
  camera.far = m * 100;
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
}

function fitSketchView(): void {
  const box = new THREE.Box3();
  let has = false;
  for (const p of sketch.points) {
    box.expandByPoint(new THREE.Vector3(p.x, p.y, 0));
    has = true;
  }
  if (!has) box.set(new THREE.Vector3(-20, -20, 0), new THREE.Vector3(100, 80, 0));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, 40);
  camera.up.set(0, 0, 1);
  camera.position.set(center.x, center.y, span * 2.2);
  camera.near = 0.1;
  camera.far = 5000;
  camera.updateProjectionMatrix();
  controls.target.set(center.x, center.y, 0);
  controls.update();
}

// ---------------------------------------------------------------------------
// Режимы и инструменты
// ---------------------------------------------------------------------------

/** Середина габарита модели вдоль оси взгляда главного вида (для разреза). */
function drawingSectionMid(): number {
  if (!currentMeshData) return 0;
  const m = kernel.measure(currentMeshData);
  const b = m.bbox;
  if (drawingBaseView === "left" || drawingBaseView === "right") {
    return (b.min[0] + b.max[0]) / 2;
  }
  return (b.min[1] + b.max[1]) / 2;
}

/** Вторая плоскость ступенчатого разреза: середина + четверть габарита. */
function drawingSectionMid2(): number {
  if (!currentMeshData) return 0;
  const m = kernel.measure(currentMeshData);
  const b = m.bbox;
  const axis = drawingBaseView === "left" || drawingBaseView === "right" ? 0 : 1;
  return (b.min[axis] + b.max[axis]) / 2 + (b.max[axis] - b.min[axis]) / 4;
}

/** Абсцисса излома: середина габарита вдоль x повёрнутого тела. */
function drawingSectionBendMid(): number {
  if (!currentMeshData) return 0;
  const m = kernel.measure(currentMeshData);
  const b = m.bbox;
  if (drawingBaseView === "left" || drawingBaseView === "right") {
    return (b.min[1] + b.max[1]) / 2;
  }
  return (b.min[0] + b.max[0]) / 2;
}

/** Центр области местного разреза по вертикали вида: середина габарита по z. */
function drawingSectionLocalMidZ(): number {
  if (!currentMeshData) return 0;
  const b = kernel.measure(currentMeshData).bbox;
  return (b.min[2] + b.max[2]) / 2;
}

/** Радиус области местного разреза по умолчанию: четверть меньшей стороны вида. */
function drawingSectionLocalRad(): number {
  if (!currentMeshData) return 5;
  const b = kernel.measure(currentMeshData).bbox;
  const dx =
    drawingBaseView === "left" || drawingBaseView === "right"
      ? b.max[1] - b.min[1]
      : b.max[0] - b.min[0];
  const dz = b.max[2] - b.min[2];
  return Math.max(1, Math.min(dx, dz) / 4);
}

/** Подпись разреза для статуса: тип, параметры плоскостей/области, штриховка. */
function sectionNoteText(): string {
  if (!drawingSectionOn) return "";
  if (drawingSectionMode === "local") {
    const area = drawingDoc?.sectionLocal;
    return area
      ? `, местный разрез (y = ${(drawingSectionAt ?? drawingSectionMid()).toFixed(1)} мм, область Ø ${(2 * area.r).toFixed(1)} мм), сечение заштриховано`
      : ", местный разрез";
  }
  const name =
    drawingSectionMode === "half"
      ? "половинный разрез"
      : drawingSectionMode === "stepped"
        ? "ступенчатый разрез"
        : "разрез";
  return `, ${name} А-А${
    drawingSectionMode === "stepped" && drawingDoc?.sectionStepped
      ? ` (y = ${(drawingSectionAt ?? drawingSectionMid()).toFixed(1)}/${drawingDoc.sectionStepped.at2.toFixed(1)} мм, излом x = ${drawingDoc.sectionStepped.bendX.toFixed(1)} мм), сечения заштрихованы`
      : ` (y = ${(drawingSectionAt ?? drawingSectionMid()).toFixed(1)} мм), сечение заштриховано`
  }`;
}

/** Подпись явного масштаба (для предупреждения о зажиме). */
function drawingScaleLabel(v: number): string {
  return v >= 1 - 1e-9 ? `${Math.round(v)}:1` : `1:${Math.round(100 / v) / 100}`;
}

/** Пересборка чертежа из текущего тела с выбранной базой главного вида. */
function rebuildDrawingDoc(): void {
  if (!currentMeshData || modelExportBlock) return;
  const m = kernel.measure(currentMeshData);
  // Отверстия для диаметральных выносов: узлы hole + круги внутренних
  // контуров эскиза и эскиза выреза (для вращения контуры не годятся —
  // они вращаются, а не проецируются окружностями).
  const holes: Array<{ x: number; y: number; r: number; depth?: number }> = [];
  const holeSeen = new Set<string>();
  const pushHole = (x: number, y: number, r: number, depth?: number): void => {
    const k = `${x.toFixed(2)}_${y.toFixed(2)}_${r.toFixed(2)}`;
    if (!holeSeen.has(k)) {
      holeSeen.add(k);
      holes.push({ x, y, r, ...(depth && depth > 0 ? { depth } : {}) });
    }
  };
  const cutDepthNow = currentOp() === "revolve" ? 0 : cutDepthParam();
  for (const n of graph.nodes) {
    if (n.kind !== "hole" || n.suppressed) continue;
    try {
      const hp = holeParamsOf(n);
      pushHole(hp.x, hp.y, hp.d / 2, hp.depth);
    } catch {
      // отверстие с некорректными параметрами — вынос не ставим
    }
  }
  // R-выносы дуг эскиза: центр и радиус из трёх точек (a, m на дуге, b).
  const arcs: Array<{ ax: number; ay: number; cx: number; cy: number; r: number }> = [];
  const arcSeen = new Set<string>();
  const pushArc = (ax: number, ay: number, cx: number, cy: number, r: number): void => {
    const k = `${ax.toFixed(2)}_${ay.toFixed(2)}_${r.toFixed(2)}`;
    if (!arcSeen.has(k)) {
      arcSeen.add(k);
      arcs.push({ ax, ay, cx, cy, r });
    }
  };
  const collectArcs = (): void => {
    for (const arc of sketch.arcs ?? []) {
      const pa = findPoint(sketch, arc.a);
      const pm = findPoint(sketch, arc.m);
      const pb = findPoint(sketch, arc.b);
      if (!pa || !pm || !pb) continue;
      const d = 2 * (pa.x * (pm.y - pb.y) + pm.x * (pb.y - pa.y) + pb.x * (pa.y - pm.y));
      if (Math.abs(d) < 1e-9) continue; // вырожденная дуга
      const ux =
        ((pa.x * pa.x + pa.y * pa.y) * (pm.y - pb.y) +
          (pm.x * pm.x + pm.y * pm.y) * (pb.y - pa.y) +
          (pb.x * pb.x + pb.y * pb.y) * (pa.y - pm.y)) / d;
      const uy =
        ((pa.x * pa.x + pa.y * pa.y) * (pb.x - pm.x) +
          (pm.x * pm.x + pm.y * pm.y) * (pa.x - pb.x) +
          (pb.x * pb.x + pb.y * pb.y) * (pm.x - pa.x)) / d;
      const r = Math.hypot(pm.x - ux, pm.y - uy);
      if (r > 1e-6 && Number.isFinite(r)) pushArc(pm.x, pm.y, ux, uy, r);
    }
  };
  collectArcs();
  if (currentOp() !== "revolve") {
    // Круги внутренних контуров: extractProfileLoops возвращает круги первыми
    // (порядок не «внешний первым»), поэтому внешний контур определяем по
    // площади — самую большую петлю не дублируем Ø-выносом (есть габарит).
    const { loops: baseLoops } = extractProfileLoops(sketchBase);
    const loopArea = (l: ProfileLoop): number => {
      if (l.kind === "circle") return Math.PI * l.r * l.r;
      let a = 0;
      const pts = l.points;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        a += p[0] * q[1] - q[0] * p[1];
      }
      return Math.abs(a) / 2;
    };
    let maxArea = 0;
    for (const l of baseLoops) maxArea = Math.max(maxArea, loopArea(l));
    for (const l of baseLoops) {
      if (l.kind === "circle" && loopArea(l) < maxArea - 1e-6) {
        pushHole(l.center[0], l.center[1], l.r);
      }
    }
    if (sketchCut) {
      const { loops: cutLoops } = extractProfileLoops(sketchCut);
      for (const l of cutLoops) {
        if (l.kind === "circle") pushHole(l.center[0], l.center[1], l.r, cutDepthNow);
      }
      const savedSketch = sketch;
      sketch = sketchCut;
      collectArcs();
      sketch = savedSketch;
    }
  }
  // R-выносы 3D-скруглений: угол берём из полилинии ребра (тело без
  // скругления), точку на дуге — как ближайшую к углу вершину меша (дуга
  // скругления ближе всех к исходному углу), наружное направление — от
  // центра габарита. Только вертикальные рёбра (дуги видны в плане).
  const filletR = filletParam();
  // Переменный радиус: радиус каждого выбранного ребра (параллельные
  // filletEdges/filletEdgeRadii); у ребра без радиуса — глобальный filletR.
  const filletRadiiMap = new Map<number, number>();
  {
    const fe = filletEdgesParam();
    const fr = filletEdgeRadiiParam();
    for (let k = 0; k < fe.length; k++) {
      const r = fr[k];
      if (Number.isFinite(r) && r > 0) filletRadiiMap.set(fe[k], r);
    }
  }
  const filletCallouts: Array<{ ax: number; ay: number; cx: number; cy: number; r: number }> = [];
  if ((filletR > 0 || filletRadiiMap.size > 0) && currentMeshData) {
    let polys = edgePolylinesCache;
    if (polys.length === 0) {
      try {
        const { loops: fl } = extractProfileLoops(sketchBase);
        const { specs: fcs, loops: fcl } =
          currentOp() === "revolve" ? revolveCutArgs() : currentCuts();
        polys = kernel.listBodyEdges(
          currentOp() === "revolve" ? [...fl, ...throughHoleLoops()] : fl,
          fcl,
          extrudeDepth(),
          { ...(currentOp() === "revolve" ? { revolve: revolveParam() } : {}), ...(fcs.length > 0 ? { cuts: fcs } : {}) }
        );
      } catch {
        polys = [];
      }
    }
    const sel = filletEdgesParam();
    const vertical = (poly: number[][]): boolean => {
      if (!poly || poly.length === 0) return false;
      let d = 0;
      for (const q of poly) {
        d = Math.max(d, Math.abs(q[0] - poly[0][0]), Math.abs(q[1] - poly[0][1]));
      }
      return d <= 0.05;
    };
    const chosen =
      sel.length > 0
        ? sel
        : filletRadiiMap.size === 0
          ? polys.map((_, i) => i).filter(i => vertical(polys[i])).slice(0, 1)
          : [];
    const p = currentMeshData.positions;
    let cx0 = 0;
    let cy0 = 0;
    let n = 0;
    for (let i = 0; i + 2 < p.length; i += 3) {
      cx0 += p[i];
      cy0 += p[i + 1];
      n++;
    }
    if (n > 0) {
      cx0 /= n;
      cy0 /= n;
    }
    const seenArc = new Set<string>();
    for (const idx of chosen.slice(0, 3)) {
      const poly = polys[idx];
      if (!vertical(poly)) continue;
      // Радиус ребра: из пары filletEdgeRadii, иначе глобальный filletR.
      const r = filletRadiiMap.get(idx) ?? filletR;
      if (!(r > 0)) continue;
      const mid = poly[Math.floor(poly.length / 2)];
      let bx = 0;
      let by = 0;
      let bd = Infinity;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const d = Math.hypot(p[i] - mid[0], p[i + 1] - mid[1]);
        if (d < bd) {
          bd = d;
          bx = p[i];
          by = p[i + 1];
        }
      }
      if (!(bd > 1e-9) || bd > 1.5 * r) continue;
      const k = `${bx.toFixed(2)}_${by.toFixed(2)}`;
      if (seenArc.has(k)) continue;
      seenArc.add(k);
      const ox = bx - cx0;
      const oy = by - cy0;
      const ol = Math.hypot(ox, oy) || 1;
      filletCallouts.push({
        ax: bx,
        ay: by,
        cx: bx - (ox / ol) * r,
        cy: by - (oy / ol) * r,
        r
      });
    }
  }
  // Резьба (ГОСТ 2.311): узлы hole с номиналом; диаметр отверстия должен
  // быть меньше номинала (сверло под резьбу), иначе резьба игнорируется.
  const threads: ThreadSpec[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== "hole" || n.suppressed) continue;
    try {
      const hp = holeParamsOf(n);
      if (hp.threadNominal > 0 && hp.d < hp.threadNominal) {
        threads.push({
          x: hp.x,
          y: hp.y,
          nominal: hp.threadNominal,
          ...(hp.threadPitch > 0 ? { pitch: hp.threadPitch } : {})
        });
      }
    } catch {
      // некорректное отверстие — без резьбы
    }
  }
  drawingThreads = threads;
  drawingDoc = buildDrawing(
    currentMeshData,
    {
      name: "Деталь",
      material: MATERIALS[material]?.name ?? "",
      massG: (m.volume / 1000) * (MATERIALS[material]?.density ?? 1),
      author: "—",
      date: new Date().toISOString().slice(0, 10),
      roughness: drawingRa === "" ? undefined : Number(drawingRa)
    },
    drawingBaseView,
    drawingIsoEnabled,
    holes,
    [...arcs, ...filletCallouts],
    drawingScaleOverride,
    drawingSectionOn
      ? {
          at: drawingSectionAt ?? drawingSectionMid(),
          mode: drawingSectionMode,
          ...(drawingSectionMode === "stepped"
            ? {
                at2: drawingSectionY2 ?? drawingSectionMid2(),
                bendX: drawingSectionXBend ?? drawingSectionBendMid()
              }
            : {}),
          ...(drawingSectionMode === "local"
            ? {
                local: {
                  cx: drawingSectionLocalX ?? drawingSectionBendMid(),
                  cy: drawingSectionLocalY ?? drawingSectionLocalMidZ(),
                  r: drawingSectionLocalR ?? drawingSectionLocalRad()
                }
              }
            : {})
        }
      : null,
    drawingDetailOn ? { holeIdx: drawingDetailAnchor, r: drawingDetailR, mult: drawingDetailMult } : null,
    threads,
    drawingBomOn
      ? drawingBomRows.map(
          (r): BomRow => ({
            name: r.name,
            qty: Math.max(1, Math.round(r.qty) || 1),
            note: r.note || undefined
          })
        )
      : [],
    drawingTechOn
      ? drawingTechItems.map(s => s.trim()).filter(Boolean).slice(0, 12)
      : []
  );
  renderDrawingCanvas();
  (window as unknown as { __drawingDoc?: unknown }).__drawingDoc = drawingDoc;
  const clampNote =
    drawingDoc?.scaleClamped && drawingScaleOverride !== null
      ? ` (запрошен ${drawingScaleLabel(drawingScaleOverride)} — не помещается)`
      : "";
  const baseNames: Record<BaseViewId, string> = {
    front: "спереди",
    back: "сзади",
    left: "слева",
    right: "справа",
    top: "сверху",
    bottom: "снизу"
  };
  const sectionNote = sectionNoteText();
  drawingHolesCount = holes.length;
  const axesNote = holes.length > 0 ? ", осевые линии отверстий" : "";
  const threadsNote = threadsNoteText();
  const detailNote = drawingDoc?.detail
    ? `, выносной элемент ${drawingDoc.detail.letter} (${drawingDoc.detail.scaleLabel})`
    : "";
  setStatus(
    `Чертёж построен: база главного вида — ${baseNames[drawingBaseView]}, три вида по ГОСТ 2.305${drawingIsoEnabled ? " + изометрия ГОСТ 2.317" : ""}${sectionNote}${axesNote}${drawingDoc?.roughness ? `, шероховатость Ra ${drawingDoc.roughness}` : ""}${threadsNote}${bomNoteText()}${techNoteText()}${detailNote}, масштаб ${drawingDoc?.scaleLabel ?? "1:1"}${clampNote}. «DXF чертежа» — экспорт, ESC — к модели.`,
    "ok"
  );
}

function setMode(next: "model" | "sketch" | "drawing"): void {
  if (mode === next) return;
  mode = next;
  cancelLiveGhost();
  if (mode === "model" && (editingCut || editingSectionIdx !== null)) setActiveSketch(false);
  if (edgePickMode && mode !== "model") exitEdgePickMode();
  if (measureMode) exitMeasureMode();
  cancelPending();
  tool = "select";
  controls.enableRotate = mode === "model";
  hintEl.textContent = modeHint(mode);
  renderer.domElement.classList.toggle("tool-cursor", mode === "sketch");
  drawingCanvas.style.display = mode === "drawing" ? "block" : "none";
  if (mode === "drawing") {
    if (!currentMeshData || modelExportBlock) {
      setStatus(modelExportBlock ?? "Чертёж: сначала постройте тело (выдавливание или вращение).", "error");
      mode = "model";
      drawingCanvas.style.display = "none";
      hintEl.textContent = modeHint("model");
      return;
    }
    rebuildDrawingDoc();
  }
  syncVisibility();
  if (mode === "sketch") fitSketchView();
  else if (mode === "model") fitModelView();
  // Последняя ошибка построения не затирается подсказкой режима: пользователь
  // должен увидеть её после смены режима (например, «Направляющая пуста»).
  const lastRebuildFailed = statusEl.classList.contains("error");
  if (!(mode === "model" && lastRebuildFailed)) {
    setStatus(
      mode === "sketch"
        ? editingCut
          ? "Эскиз выреза: нарисуйте замкнутый контур — глубина: сквозь или карман (правая панель)."
          : editingSectionIdx !== null
            ? "Сечение лофта: нарисуйте замкнутый контур; z задайте справа."
            : editingGuideIdx !== null
              ? "Направляющая лофта: ломаная отрезками; вертикальная ось эскиза — высота детали (z)."
              : "Режим эскиза: рисуйте, выбирайте точки и накладывайте ограничения."
        : mode === "drawing"
          ? `Чертёж построен: база главного вида — ${({ front: "спереди", back: "сзади", left: "слева", right: "справа", top: "сверху", bottom: "снизу" } as Record<BaseViewId, string>)[drawingBaseView]}, три вида по ГОСТ 2.305${drawingIsoEnabled ? " + изометрия ГОСТ 2.317" : ""}${drawingSectionOn ? sectionNoteText() : ""}${drawingHolesCount > 0 ? ", осевые линии отверстий" : ""}${drawingDoc?.chamferC ? `, фаска ${drawingDoc.chamferC}×45°` : ""}${drawingDoc?.roughness ? `, шероховатость Ra ${drawingDoc.roughness}` : ""}${threadsNoteText()}${bomNoteText()}${techNoteText()}${drawingDoc?.detail ? `, выносной элемент ${drawingDoc.detail.letter} (${drawingDoc.detail.scaleLabel})` : ""}, масштаб ${drawingDoc?.scaleLabel ?? "1:1"}${drawingDoc?.scaleClamped && drawingScaleOverride !== null ? ` (запрошен ${drawingScaleLabel(drawingScaleOverride)} — не помещается)` : ""}. «DXF чертежа» — экспорт, ESC — к модели.`
          : "Режим 3D: изменяйте размеры справа — тело пересоберётся."
    );
  }
  renderAll();
}

function syncVisibility(): void {
  const hasSolid = currentMeshData !== null;
  // Призрак тела под любым редактируемым эскизом (базовый, вырез, сечение,
  // направляющая) — как в «тяжёлых» CAD: контур рисуют поверх полупрозрачного
  // тела, а не в пустоте.
  const ghost = mode === "sketch" && hasSolid;
  sketchGroup.visible = mode === "sketch" || !hasSolid;
  if (solidMesh) {
    solidMesh.visible = mode === "model" || ghost;
    const mat = solidMesh.material as THREE.MeshStandardMaterial;
    mat.transparent = ghost;
    mat.opacity = ghost ? 0.35 : 1;
    mat.depthWrite = !ghost;
    mat.needsUpdate = true;
  }
  document.body.dataset.cutref = ghost ? "on" : "off";
}

function setTool(next: "select" | "line" | "rect" | "circle" | "arc" | "spline" | "bspline" | "superellipse"): void {
  cancelPending();
  tool = next;
  splineCtl = next === "bspline";
  updateActionButtons();
}

function cancelPending(): void {
  chainStartId = null;
  lastChainId = null;
  rectFirst = null;
  circleCenterId = null;
  arcStartId = null;
  arcEndId = null;
  seCenterId = null;
  splinePts = [];
  previewLine.visible = false;
  previewRect.visible = false;
  previewCircle.visible = false;
  previewArc.visible = false;
  previewSpline.visible = false;
  previewSuperellipse.visible = false;
}

// ---------------------------------------------------------------------------
// Создание сущностей
// ---------------------------------------------------------------------------

function ensurePoint(sx: number, sy: number, world: THREE.Vector3): string {
  const snapped = pickPoint(sx, sy);
  if (snapped) return snapped;
  const isFirst = sketch.points.length === 0;
  const id = nextId("p");
  sketch.points.push({ id, x: world.x, y: world.y, fixed: isFirst || undefined });
  return id;
}

function addLineEntity(a: string, b: string): void {
  sketch.lines.push({ id: nextId("l"), a, b });
}

function applyConstraint(constraint: SketchConstraint): string | null {
  const error = addConstraint(sketch, constraint);
  return error;
}

// ---------------------------------------------------------------------------
// Клик инструментом
// ---------------------------------------------------------------------------

function handleToolClick(sx: number, sy: number, world: THREE.Vector3, shiftKey: boolean): void {
  if (tool === "select") {
    const hit = pickEntity(sx, sy);
    if (!hit) {
      if (!shiftKey) selection.clear();
    } else if (shiftKey) {
      if (selection.has(hit)) selection.delete(hit);
      else selection.add(hit);
    } else {
      selection.clear();
      selection.add(hit);
    }
    updateActionButtons();
    updateOverlay();
    return;
  }

  if (tool === "line") {
    if (chainStartId === null || lastChainId === null) {
      const startId = ensurePoint(sx, sy, world);
      chainStartId = startId;
      lastChainId = startId;
      setStatus("Линия: укажите следующую точку. ПКМ или ESC — завершить.");
      return;
    }
    const endId = ensurePoint(sx, sy, world);
    if (endId === lastChainId) {
      finishChain();
      return;
    }
    addLineEntity(lastChainId, endId);
    lastChainId = endId;
    if (endId === chainStartId) {
      finishChain();
      return;
    }
    setStatus("Продолжение цепочки: кликните следующую точку.");
    rebuild();
    return;
  }

  if (tool === "rect") {
    if (!rectFirst) {
      const id = ensurePoint(sx, sy, world);
      const p = findPoint(sketch, id);
      if (!p) return;
      rectFirst = { id, x: p.x, y: p.y };
      setStatus("Прямоугольник: укажите противоположный угол.");
      return;
    }
    const cornerId = ensurePoint(sx, sy, world);
    const corner = findPoint(sketch, cornerId);
    const first = findPoint(sketch, rectFirst.id);
    if (!corner || !first) {
      rectFirst = null;
      return;
    }
    const x1 = first.x;
    const y1 = first.y;
    const x2 = corner.x;
    const y2 = corner.y;
    if (Math.abs(x2 - x1) < 1e-9 || Math.abs(y2 - y1) < 1e-9) {
      setStatus("Углы прямоугольника должны различаться по X и Y.", "error");
      rectFirst = null;
      return;
    }
    const pA = nextId("p"); // (x2, y1)
    const pB = nextId("p"); // (x1, y2)
    sketch.points.push({ id: pA, x: x2, y: y1 });
    sketch.points.push({ id: pB, x: x1, y: y2 });
    const l1 = nextId("l");
    const l2 = nextId("l");
    const l3 = nextId("l");
    const l4 = nextId("l");
    sketch.lines.push({ id: l1, a: rectFirst.id, b: pA });
    sketch.lines.push({ id: l2, a: pA, b: cornerId });
    sketch.lines.push({ id: l3, a: cornerId, b: pB });
    sketch.lines.push({ id: l4, a: pB, b: rectFirst.id });
    const errors: string[] = [];
    for (const [type, targets] of [
      ["horizontal", [l1, l3]],
      ["vertical", [l2, l4]]
    ] as const) {
      const err = applyConstraint({ id: nextId("k"), type, targets: [...targets] });
      if (err) errors.push(err);
    }
    rectFirst = null;
    setStatus(
      errors.length > 0
        ? `Прямоугольник построен, но: ${errors.join("; ")}`
        : "Прямоугольник построен (горизонтали/вертикали наложены).",
      errors.length > 0 ? "error" : "ok"
    );
    rebuild();
    return;
  }

  if (tool === "circle") {
    if (!circleCenterId) {
      circleCenterId = ensurePoint(sx, sy, world);
      setStatus("Окружность: укажите точку на радиусе.");
      return;
    }
    const center = findPoint(sketch, circleCenterId);
    if (!center) {
      circleCenterId = null;
      return;
    }
    const r = Math.hypot(world.x - center.x, world.y - center.y);
    if (r < 0.5) {
      setStatus("Радиус слишком мал — укажите точку дальше от центра.", "error");
      return;
    }
    sketch.circles.push({ id: nextId("c"), center: circleCenterId, r });
    circleCenterId = null;
    setStatus("Окружность построена. Наложите радиус, чтобы закрепить размер.", "ok");
    rebuild();
  }

  if (tool === "superellipse") {
    if (!seCenterId) {
      seCenterId = ensurePoint(sx, sy, world);
      setStatus("Суперэллипс: укажите угол габарита (полуоси a и b по X и Y).");
      return;
    }
    const center = findPoint(sketch, seCenterId);
    if (!center) {
      seCenterId = null;
      return;
    }
    const a = Math.abs(world.x - center.x);
    const b = Math.abs(world.y - center.y);
    if (a < 0.5 || b < 0.5) {
      setStatus("Полуоси слишком малы — укажите угол дальше от центра по обеим осям.", "error");
      return;
    }
    const rawN = Number(el<HTMLInputElement>("#seExponent").value);
    const n = Number.isFinite(rawN) && rawN >= 1 ? Math.min(rawN, 20) : 4;
    sketch.superellipses ??= [];
    sketch.superellipses.push({ id: nextId("se"), center: seCenterId, a, b, n });
    seCenterId = null;
    previewSuperellipse.visible = false;
    setStatus(`Суперэллипс построен (n=${n}). Контур замкнут — готов к выдавливанию.`, "ok");
    rebuild();
  }

  if (tool === "arc") {
    if (!arcStartId) {
      arcStartId = ensurePoint(sx, sy, world);
      setStatus("Дуга: укажите конец дуги.");
      return;
    }
    if (!arcEndId) {
      const endId = ensurePoint(sx, sy, world);
      if (endId === arcStartId) {
        setStatus("Конец дуги должен отличаться от начала.", "error");
        return;
      }
      arcEndId = endId;
      setStatus("Дуга: укажите точку на дуге (изгиб).");
      return;
    }
    const pa = findPoint(sketch, arcStartId);
    const pb = findPoint(sketch, arcEndId);
    if (!pa || !pb) {
      cancelPending();
      return;
    }
    // Проверяем изгиб ДО создания точки — вырожденная дуга не оставляет мусор.
    const probe = circumCircle([pa.x, pa.y], [pb.x, pb.y], [world.x, world.y]);
    if (!probe || probe.r < 0.5) {
      setStatus("Дуга вырождена или слишком мала — укажите точку на изгибе.", "error");
      return;
    }
    const midId = ensurePoint(sx, sy, world);
    const pm = findPoint(sketch, midId);
    if (!pm || midId === arcStartId || midId === arcEndId) {
      setStatus("Точка дуги должна отличаться от концов.", "error");
      return;
    }
    if (!arcPolyline([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y])) {
      setStatus("Дуга вырождена (точки на одной прямой).", "error");
      return;
    }
    sketch.arcs.push({ id: nextId("ar"), a: arcStartId, m: midId, b: arcEndId });
    arcStartId = null;
    arcEndId = null;
    previewArc.visible = false;
    setStatus("Дуга построена. Наложите радиус, чтобы закрепить размер.", "ok");
    rebuild();
  }

  if (tool === "spline" || tool === "bspline") {
    if (splinePts.length >= SPLINE_MAX_POINTS) {
      setStatus(`Сплайн: максимум ${SPLINE_MAX_POINTS} точек — завершите построение.`, "error");
      return;
    }
    const id = ensurePoint(sx, sy, world);
    if (splinePts.length > 0 && id === splinePts[splinePts.length - 1]) return;
    splinePts.push(id);
    const kind = splineCtl ? "B-сплайн" : "Сплайн";
    setStatus(
      splinePts.length === 1
        ? `${kind}: укажите ${splineCtl ? "контрольные точки (минимум 4" : "следующую точку (минимум 3"}, завершение — Enter / двойной клик / правая кнопка).`
        : `${kind}: точек ${splinePts.length}. Завершите — Enter / двойной клик / правая кнопка.`
    );
  }
}

function finishChain(): void {
  chainStartId = null;
  lastChainId = null;
  previewLine.visible = false;
  rebuild();
}

/** Завершает сплайн: минимум 3 различных точки, иначе предупреждение. */
function commitSpline(): void {
  const minPts = splineCtl ? 4 : 3;
  if (splinePts.length < minPts) {
    setStatus(
      `${splineCtl ? "B-сплайн" : "Сплайн"}: нужно минимум ${minPts} точек (Enter / двойной клик — завершить).`,
      "error"
    );
    return;
  }
  const coords: Array<[number, number]> = [];
  for (const id of splinePts) {
    const p = findPoint(sketch, id);
    if (!p) {
      cancelPending();
      setStatus("Сплайн: точка построения не найдена.", "error");
      return;
    }
    coords.push([p.x, p.y]);
  }
  const poly = splineCtl ? splineControlPolyline(coords) : splinePolyline(coords);
  if (!poly) {
    setStatus(
      splineCtl
        ? "B-сплайн вырожден — нужно минимум 4 различных контрольных точки."
        : "Сплайн вырожден — нужно минимум 3 различных точки.",
      "error"
    );
    return;
  }
  if (!sketch.splines) sketch.splines = [];
  const closed = el<HTMLInputElement>("#splineClosed").checked;
  sketch.splines.push({
    id: nextId("sp"),
    points: [...splinePts],
    closed: closed || undefined,
    mode: splineCtl ? "control" : undefined
  });
  splinePts = [];
  previewSpline.visible = false;
  setStatus(
    splineCtl
      ? `B-сплайн построен${closed ? " и замкнут — контур готов к выдавливанию" : ""}: кривая скользит по полигону, концы закреплены. Контрольные точки можно перетаскивать.`
      : `Сплайн построен${closed ? " и замкнут — контур готов к выдавливанию" : ""}. Точки можно перетаскивать и ограничивать.`,
    "ok"
  );
  rebuild();
}

// ---------------------------------------------------------------------------
// Перетаскивание точек
// ---------------------------------------------------------------------------

/** Отложенный rAF-пересбор тела во время драга (не чаще кадра). */
let ghostRaf = 0;
function scheduleLiveGhost(): void {
  if (ghostRaf) return;
  ghostRaf = requestAnimationFrame(() => {
    ghostRaf = 0;
    rebuildCore(true);
  });
}
function cancelLiveGhost(): void {
  if (ghostRaf) {
    cancelAnimationFrame(ghostRaf);
    ghostRaf = 0;
  }
}

function movePoint(id: string, world: THREE.Vector3): void {
  const p = findPoint(sketch, id);
  if (!p) return;
  p.x = world.x;
  p.y = world.y;
  solveSketch(sketch);
  updateOverlay();
  // Живой призрак: тело следует за вершиной ещё до отпускания кнопки.
  scheduleLiveGhost();
}

function snapDraggedPoint(id: string): boolean {
  const p = findPoint(sketch, id);
  if (!p) return false;
  const s = projectToScreen(p.x, p.y);
  let best: string | null = null;
  let bestDist = PICK_POINT_PX;
  for (const other of sketch.points) {
    if (other.id === id) continue;
    const os = projectToScreen(other.x, other.y);
    const d = Math.hypot(os.x - s.x, os.y - s.y);
    if (d < bestDist) {
      bestDist = d;
      best = other.id;
    }
  }
  if (!best) return false;
  const exists = sketch.constraints.some(
    c =>
      c.type === "coincident" &&
      ((c.targets[0] === id && c.targets[1] === best) ||
        (c.targets[0] === best && c.targets[1] === id))
  );
  if (exists) return false;
  const error = applyConstraint({ id: nextId("k"), type: "coincident", targets: [id, best] });
  if (error) return false;
  setStatus(`Совпадение: ${entityLabel(id)} ↔ ${entityLabel(best)}`, "ok");
  return true;
}

// ---------------------------------------------------------------------------
// Действия ограничений
// ---------------------------------------------------------------------------

function selectedOf(kind: "point" | "line" | "circle" | "arc"): string[] {
  return [...selection].filter(id => {
    if (kind === "point") return findPoint(sketch, id) !== undefined;
    if (kind === "line") return findLine(sketch, id) !== undefined;
    if (kind === "arc") return (sketch.arcs ?? []).some(a => a.id === id);
    return findCircle(sketch, id) !== undefined;
  });
}

function afterConstraintChange(focusLastDim = false): void {
  renderConstraints();
  renderDims(true);
  if (focusLastDim) {
    const inputs = dimsEl.querySelectorAll<HTMLInputElement>("input[data-did]");
    const input = inputs[inputs.length - 1];
    if (input) {
      input.focus();
      input.select();
    }
  }
  rebuild();
}

function actionDistance(): void {
  const pts = selectedOf("point");
  if (pts.length !== 2) {
    setStatus("Расстояние: выделите ровно две точки.", "error");
    return;
  }
  const a = findPoint(sketch, pts[0]);
  const b = findPoint(sketch, pts[1]);
  if (!a || !b) return;
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d < 1e-9) {
    setStatus("Точки совпадают — расстояние не определено.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "distance",
    targets: [pts[0], pts[1]],
    value: Math.round(d * 1000) / 1000
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Размер добавлен — измените значение справа.", "ok");
  afterConstraintChange(true);
}

function actionRadius(): void {
  const circles = selectedOf("circle");
  const arcs = selectedOf("arc");
  let value = 0;
  let target = "";
  if (circles.length === 1 && arcs.length === 0) {
    const c = findCircle(sketch, circles[0]);
    if (!c || c.r <= 0) return;
    value = Math.round(c.r * 1000) / 1000;
    target = circles[0];
  } else if (arcs.length === 1 && circles.length === 0) {
    const arc = (sketch.arcs ?? []).find(a => a.id === arcs[0]);
    if (!arc) return;
    const pa = findPoint(sketch, arc.a);
    const pm = findPoint(sketch, arc.m);
    const pb = findPoint(sketch, arc.b);
    if (!pa || !pm || !pb) return;
    const circ = circumCircle([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y]);
    if (!circ) {
      setStatus("Дуга вырождена — радиус не определён.", "error");
      return;
    }
    value = Math.round(circ.r * 1000) / 1000;
    target = arcs[0];
  } else {
    setStatus("Радиус: выделите одну окружность или дугу.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "radius",
    targets: [target],
    value
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Размер добавлен — измените значение справа.", "ok");
  afterConstraintChange(true);
}

function actionHorizontalVertical(type: "horizontal" | "vertical"): void {
  const lines = selectedOf("line");
  if (lines.length === 0) {
    setStatus(type === "horizontal" ? "Выделите линию для горизонтальности." : "Выделите линию для вертикальности.", "error");
    return;
  }
  const errors: string[] = [];
  for (const lineId of lines) {
    const error = applyConstraint({ id: nextId("k"), type, targets: [lineId] });
    if (error) errors.push(error);
  }
  setStatus(
    errors.length === 0 ? `${type === "horizontal" ? "Горизонталь" : "Вертикаль"}: наложено (${lines.length}).` : errors.join("; "),
    errors.length === 0 ? "ok" : "error"
  );
  if (errors.length === 0) afterConstraintChange();
}

function actionCoincident(): void {
  const pts = selectedOf("point");
  if (pts.length !== 2) {
    setStatus("Совпадение: выделите ровно две точки.", "error");
    return;
  }
  const error = applyConstraint({ id: nextId("k"), type: "coincident", targets: pts });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Точки объединены (совпадение).", "ok");
  afterConstraintChange();
}

function actionTangent(): void {
  const lines = selectedOf("line");
  const circles = selectedOf("circle");
  if (lines.length !== 1 || circles.length !== 1 || selection.size !== 2) {
    setStatus("Касание: выделите одну линию и одну окружность.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "tangent",
    targets: [lines[0], circles[0]]
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Касание наложено.", "ok");
  afterConstraintChange();
}

function actionParallel(): void {
  const lines = selectedOf("line");
  if (lines.length !== 2 || selection.size !== 2) {
    setStatus("Параллельность: выделите две линии.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "parallel",
    targets: lines
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Параллельность наложена.", "ok");
  afterConstraintChange();
}

function actionPerpendicular(): void {
  const lines = selectedOf("line");
  if (lines.length !== 2 || selection.size !== 2) {
    setStatus("Перпендикулярность: выделите две линии.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "perpendicular",
    targets: lines
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Перпендикулярность наложена.", "ok");
  afterConstraintChange();
}

function actionSymmetric(): void {
  const pts = selectedOf("point");
  const lines = selectedOf("line");
  if (pts.length !== 2 || lines.length !== 1 || selection.size !== 3) {
    setStatus("Симметрия: выделите две точки и линию-ось.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "symmetric",
    targets: [pts[0], pts[1], lines[0]]
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Симметрия наложена.", "ok");
  afterConstraintChange();
}


function actionEqual(): void {
  const lines = selectedOf("line");
  const circles = selectedOf("circle");
  let targets: string[] = [];
  let label = "";
  if (lines.length === 2 && selection.size === 2) {
    targets = lines;
    label = "длин линий";
  } else if (circles.length === 2 && selection.size === 2) {
    targets = circles;
    label = "радиусов окружностей";
  } else {
    setStatus("Равенство: выделите две линии или две окружности.", "error");
    return;
  }
  const error = applyConstraint({ id: nextId("k"), type: "equal", targets });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus(`Равенство ${label} наложено.`, "ok");
  afterConstraintChange();
}

function actionMidpoint(): void {
  const pts = selectedOf("point");
  const lines = selectedOf("line");
  if (pts.length !== 1 || lines.length !== 1 || selection.size !== 2) {
    setStatus("Середина: выделите точку и линию.", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "midpoint",
    targets: [pts[0], lines[0]]
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus("Точка привязана к середине линии.", "ok");
  afterConstraintChange(true);
}

function actionAngle(): void {
  const lines = selectedOf("line");
  if (lines.length !== 2 || selection.size !== 2) {
    setStatus("Угол: выделите две линии.", "error");
    return;
  }
  const l1 = findLine(sketch, lines[0]);
  const l2 = findLine(sketch, lines[1]);
  if (!l1 || !l2) return;
  const pa1 = findPoint(sketch, l1.a);
  const pb1 = findPoint(sketch, l1.b);
  const pa2 = findPoint(sketch, l2.a);
  const pb2 = findPoint(sketch, l2.b);
  if (!pa1 || !pb1 || !pa2 || !pb2) return;
  const th1 = Math.atan2(pb1.y - pa1.y, pb1.x - pa1.x);
  const th2 = Math.atan2(pb2.y - pa2.y, pb2.x - pa2.x);
  let deg = ((th1 - th2) * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  deg = Math.round(deg * 10) / 10;
  if (deg <= 0 || deg >= 360) {
    setStatus("Линии сонаправлены — используйте «Параллельность».", "error");
    return;
  }
  const error = applyConstraint({
    id: nextId("k"),
    type: "angle",
    targets: lines,
    value: deg
  });
  if (error) {
    setStatus(error, "error");
    return;
  }
  setStatus(`Угол задан: ${deg}° — измените значение справа.`, "ok");
  afterConstraintChange(true);
}

function actionFix(): void {
  const pts = selectedOf("point");
  if (pts.length === 0) {
    setStatus("Закрепление: выделите точки.", "error");
    return;
  }
  const anyFree = pts.some(id => !findPoint(sketch, id)?.fixed);
  for (const id of pts) setPointFixed(sketch, id, anyFree);
  setStatus(anyFree ? "Точки закреплены." : "Точки откреплены.", "ok");
  selection.clear();
  updateActionButtons();
  rebuild();
}

function deleteSelection(): void {
  if (selection.size === 0) return;
  const points = selectedOf("point");

  for (const pid of points) {
    const usedByLine = sketch.lines.some(
      l => (l.a === pid || l.b === pid) && !selection.has(l.id)
    );
    const usedByCircle = sketch.circles.some(
      c => c.center === pid && !selection.has(c.id)
    );
    const usedByArc = (sketch.arcs ?? []).some(
      a => (a.a === pid || a.m === pid || a.b === pid) && !selection.has(a.id)
    );
    const usedBySpline = (sketch.splines ?? []).some(
      s => s.points.includes(pid) && !selection.has(s.id)
    );
    const usedBySuperellipse = (sketch.superellipses ?? []).some(
      s => s.center === pid && !selection.has(s.id)
    );
    if (usedByLine || usedByCircle || usedByArc || usedBySpline || usedBySuperellipse) {
      setStatus(`Нельзя удалить ${entityLabel(pid)}: к ней привязаны другие объекты.`, "error");
      return;
    }
  }
  sketch.lines = sketch.lines.filter(l => !selection.has(l.id));
  sketch.circles = sketch.circles.filter(c => !selection.has(c.id));
  if (sketch.arcs) sketch.arcs = sketch.arcs.filter(a => !selection.has(a.id));
  if (sketch.splines) sketch.splines = sketch.splines.filter(s => !selection.has(s.id));
  if (sketch.superellipses) sketch.superellipses = sketch.superellipses.filter(s => !selection.has(s.id));
  sketch.points = sketch.points.filter(p => !selection.has(p.id));
  const alive = (id: string) =>
    findPoint(sketch, id) || findLine(sketch, id) || findCircle(sketch, id) ||
    (sketch.arcs ?? []).some(a => a.id === id) ||
    (sketch.splines ?? []).some(s => s.id === id) ||
    (sketch.superellipses ?? []).some(s => s.id === id);
  sketch.constraints = sketch.constraints.filter(c => c.targets.every(alive));
  selection.clear();
  setStatus("Объекты удалены.", "ok");
  renderAll();
  rebuild();
}

// ---------------------------------------------------------------------------
// Ключевой конвейер: решение → контуры → тело
// ---------------------------------------------------------------------------

function clearSolid(): void {
  if (solidMesh) {
    solidMesh.geometry.dispose();
    solidGroup.remove(solidMesh);
    solidMesh = null;
  }
  currentMeshData = null;
  modelExportBlock = null;
  drawingDoc = null;
  const context = drawingCanvas.getContext("2d");
  context?.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
}

function applyMesh(data: MeshData): void {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  if (solidMesh) {
    solidMesh.geometry.dispose();
    solidMesh.geometry = geo;
  } else {
    solidMesh = new THREE.Mesh(geo, solidMaterial);
    solidGroup.add(solidMesh);
  }
  currentMeshData = data;
}

// --- История (отмена/повтор) ---

function stateSnapshot(): string {
  return JSON.stringify({
    sketch: sketchBase,
    sketchCut,
    sketchSections,
    editingSectionIdx,
    graph,
    material
  });
}

function commitHistory(): void {
  if (restoring) return;
  const snap = stateSnapshot();
  if (historyIndex >= 0 && history[historyIndex] === snap) return;
  history.splice(historyIndex + 1);
  history.push(snap);
  if (history.length > HISTORY_LIMIT) history.shift();
  historyIndex = history.length - 1;
  updateHistoryUI();
}

function updateHistoryUI(): void {
  undoBtn.disabled = historyIndex <= 0;
  redoBtn.disabled = historyIndex >= history.length - 1;
  historyLabel.textContent =
    history.length > 0 ? `${historyIndex + 1}/${history.length}` : "";
}

function restoreHistory(index: number): void {
  if (index < 0 || index >= history.length || index === historyIndex) return;
  if (mode === "drawing") setMode("model");
  cancelPending();
  const state = JSON.parse(history[index]) as {
    sketch: Sketch;
    sketchCut?: Sketch | null;
    sketchSections?: Array<{ sketch: Sketch; nodeId: string }>;
    editingSectionIdx?: number | null;
    graph: FeatureGraph;
    material?: string;
  };
  restoring = true;
  historyIndex = index;
  sketchBase = state.sketch;
  sketchCut = state.sketchCut ?? null;
  sketchSections = (state.sketchSections ?? []).map(x => ({
    sketch: x.sketch,
    nodeId: x.nodeId
  }));
  editingSectionIdx =
    typeof state.editingSectionIdx === "number" &&
    sketchSections[state.editingSectionIdx] !== undefined
      ? state.editingSectionIdx
      : null;
  editingCut = editingCut && sketchCut !== null;
  sketch =
    editingCut && sketchCut
      ? sketchCut
      : editingSectionIdx !== null
        ? sketchSections[editingSectionIdx].sketch
        : sketchBase;
  graph = state.graph;
  if (state.material && MATERIALS[state.material]) {
    material = state.material;
    materialSelect.value = material;
  }
  selection.clear();
  syncDepthInput();
  renderAll();
  rebuild();
  restoring = false;
  updateHistoryUI();
  setStatus(`История: состояние ${index + 1}/${history.length}.`, "ok");
}

function undo(): void {
  if (historyIndex > 0) restoreHistory(historyIndex - 1);
}

function redo(): void {
  if (historyIndex < history.length - 1) restoreHistory(historyIndex + 1);
}

/**
 * Пересборка тела. live=true — «живой призрак» во время перетаскивания вершины
 * эскиза: тело пересобирается из текущего эскиза, но без записи истории,
 * без статусов/дерева и без затирания последнего хорошего тела при переходных
 * ошибках (пустой контур и т.п.).
 */
function rebuildCore(live = false): void {
  // При изменении модели закрываем старый чертёж, чтобы не экспортировать устаревший вид.
  if (!live && mode === "drawing") setMode("model");
  modelExportBlock = null;
  const evaluation = evaluateFeatureGraph(graph);
  if (!evaluation.valid) {
    if (live) return;
    clearSolid();
    syncVisibility();
    setStatus(`Граф операций: ${evaluation.issues.map(i => i.message).join("; ")}`, "error");
    renderTree();
    renderReadout();
    updateActionButtons();
    return;
  }

  const solveResult = solveSketch(sketchBase);
  lastSolve = solveResult;
  if (
    sketchCut &&
    (sketchCut.points.length > 0 || sketchCut.lines.length > 0 || sketchCut.circles.length > 0)
  ) {
    const cutSolve = solveSketch(sketchCut);
    if (!cutSolve.ok) {
      if (live) return;
      clearSolid();
      syncVisibility();
      setStatus("Эскиз выреза: конфликт ограничений — исправьте размеры.", "error");
      renderTree();
      renderReadout();
      updateActionButtons();
      return;
    }
  }
  updateOverlay();

  if (!solveResult.ok) {
    if (live) return;
    clearSolid();
    syncVisibility();
    const kinds = solveResult.conflicts.length;
    setStatus(
      solveResult.converged
        ? `Конфликт ограничений (${kinds}) — проверьте размеры.`
        : "Решатель не сошёлся — проверьте ограничения.",
      "error"
    );
    renderTree();
    renderReadout();
    updateActionButtons();
    return;
  }

  // Импорт STEP/IGES: терминальное тело из файла — приоритет над эскизным телом.
  const importNode = graph.nodes.find(n => n.kind === "import");
  if (importNode && !importNode.suppressed) {
    if (live) return; // тело импорта не зависит от эскиза
    try {
      const fmt: "step" | "iges" =
        String(importNode.parameters.format) === "iges" ? "iges" : "step";
      const src = String(importNode.parameters.source ?? "");
      let mesh: MeshData;
      if (shapeImportCache && shapeImportCache.src === src && shapeImportCache.format === fmt) {
        mesh = shapeImportCache.mesh;
      } else {
        mesh = kernel.importShapeText(src, fmt).mesh;
        shapeImportCache = { src, format: fmt, mesh };
      }
      applyMesh(mesh);
      syncVisibility();
      const kb = Math.max(1, Math.round(src.length / 1024));
      setStatus(
        `Импорт ${fmt.toUpperCase()}: геометрия файла (${kb} КБ) как один объект; структура и материалы сборки не редактируются. Эскиз и вырезы не применяются.`,
        "ok"
      );
    } catch (err) {
      clearSolid();
      syncVisibility();
      setStatus(err instanceof Error ? err.message : "Ошибка импорта", "error");
    }
    renderTree();
    renderReadout();
    updateActionButtons();
    return;
  }

  const extrudeNode = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (extrudeNode?.suppressed) {
    if (live) return;
    clearSolid();
    syncVisibility();
    setStatus("Выдавливание подавлено — тело скрыто.");
    renderTree();
    renderReadout();
    updateActionButtons();
    return;
  }

  const { loops, issues } = extractProfileLoops(sketchBase);
  if (loops.length === 0) {
    if (live) return;
    clearSolid();
    syncVisibility();
    setStatus(
      sketchBase.points.length === 0
        ? "Эскиз пуст — выберите инструмент слева и нарисуйте контур."
        : issues.length > 0
          ? issues.join("; ")
          : "Нет замкнутого контура для выдавливания."
    );
    renderTree();
    renderReadout();
    updateActionButtons();
    return;
  }

  try {
    const depth = extrudeDepth();
    const cutNode = graph.nodes.find(n => n.kind === "cut");
    const op = currentOp();
    const { specs: cutSpecs, loops: cutLoops } = op === "revolve" ? revolveCutArgs() : currentCuts();
    const rv = revolveParam();
    const cutsUsable = cutSpecs.length > 0;
    let result;
    const loftExtraWarn: string[] = [];
    if (op === "loft") {
      if (!sketchCut || cutNode?.suppressed) {
        throw new Error(
          "Для лофта нужен второй профиль — нажмите «+ Верхний профиль» и нарисуйте замкнутый контур"
        );
      }
      const { loops: topLoops, issues: topIssues } = extractProfileLoops(sketchCut);
      if (topLoops.length === 0) {
        throw new Error("Верхний профиль лофта пуст — нарисуйте замкнутый контур в Эскизе 2");
      }
      if (topIssues.length > 0) loftExtraWarn.push(...topIssues);
      if (loops.length > 1) {
        loftExtraWarn.push("в нижнем профиле лофта используется только внешний контур");
      }
      if (topLoops.length > 1) {
        loftExtraWarn.push("в верхнем профиле лофта используется только внешний контур");
      }
      const usable = activeSections();
      const activeSecs = usable.filter(x => !x.node.suppressed);
      const mutedSecs = usable.length - activeSecs.length;
      if (mutedSecs > 0) {
        loftExtraWarn.push(`отключённых сечений пропущено: ${mutedSecs}`);
      }
      const guides = currentLoftGuides();
      if (activeSecs.length > 0 && guides.length > 0) {
        throw new Error("Направляющие с промежуточными сечениями не поддерживаются — только нижнее и верхнее");
      }
      if (activeSecs.length > 0) {
        const secLoops: ProfileLoop[] = [loops[0]];
        const zs: number[] = [0];
        for (const { e, node } of activeSecs) {
          const { loops: secLoopsExtracted } = extractProfileLoops(e.sketch);
          if (secLoopsExtracted.length === 0) {
            throw new Error(`Сечение «${node.label}» пусто — нарисуйте замкнутый контур`);
          }
          secLoops.push(secLoopsExtracted[0]);
          zs.push(sectionZOf(node.id));
        }
        secLoops.push(topLoops[0]);
        zs.push(depth);
        result = kernel.loftProfileSections(secLoops, zs);
      } else if (guides.length > 0) {
        result = kernel.loftProfileSections([loops[0], topLoops[0]], [0, depth], guides);
      } else {
        result = kernel.loftProfile(loops[0], topLoops[0], depth);
      }
    } else if (op === "revolve") {
      result = kernel.revolveProfile(
        [...loops, ...throughHoleLoops()],
        {
          ...rv,
          fillet: filletParam(),
          chamfer: chamferParam(),
          ...(cutSpecs.length > 0 ? { cuts: cutSpecs } : {}),
          ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
          ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
        },
        cutLoops
      );
    } else if (cutsUsable) {
      result = kernel.extrudeProfileWithCutSpecs(loops, cutSpecs, depth, {
        fillet: filletParam(),
        chamfer: chamferParam(),
        ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
        ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
      });
    } else {
      result = kernel.extrudeProfile(loops, depth, {
        fillet: filletParam(),
        chamfer: chamferParam(),
        taperDeg: taperParam(),
        ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
        ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
      });
    }
    applyMesh(result.mesh);
    syncVisibility();
    if (live) {
      // Тестируемый шов: объём живого призрака во время перетаскивания (DOM).
      document.body.dataset.ghostVolume = kernel.measure(result.mesh).volume.toFixed(1);
    } else {
      delete document.body.dataset.ghostVolume;
    }
    if (live) return;
    const dofText =
      solveResult.dof === 0 ? "эскиз полностью определён" : `свобод: ${solveResult.dof}`;
    const warn = [...issues, ...result.warnings, ...loftExtraWarn];
    if (result.warnings.some(w => w.includes("Внешний контур пропущен"))) {
      modelExportBlock = "3D-экспорт запрещён: несколько отдельных контуров, тело построено не полностью. Разделите детали на проекты.";
    }
    const cutDepthNow = cutDepthParam();
    const guidesActive = (() => {
      try {
        return op === "loft" ? currentLoftGuides().length : 0;
      } catch {
        return -1; // направляющая с проблемами — ошибка всплывёт в статусе построения
      }
    })();
    const activeHoles = graph.nodes.filter(n => n.kind === "hole" && !n.suppressed);
    const cutNote = op === "loft"
      ? (cutNode && !cutNode.suppressed
          ? ` · верхний профиль готов${sketchSections.length > 0 ? ` · сечений: ${sketchSections.length}` : ""}${guidesActive > 0 ? ` · направляющих: ${guidesActive}` : ""}${guidesActive < 0 ? " · ⚠ направляющая с ошибкой" : ""}`
          : " · верхний профиль отсутствует")
      : cutLoops.length > 0 || (op === "revolve" && cutDepthNow > 0)
        ? ` · вырезов: ${Math.max(cutLoops.length, cutDepthNow > 0 ? 1 : 0)}${cutDepthNow > 0 ? `, карманный ${cutDepthNow} мм` : ""}`
        : cutNode && cutNode.suppressed
          ? " · вырез отключён"
          : "";
    const holeNote = (() => {
      if (activeHoles.length === 0) return "";
      const shown = activeHoles;
      if (shown.length === 0) return "";
      const parts = shown.map(h => {
        const hp = holeParamsOf(h);
        return `Ø${hp.d}${hp.depth > 0 ? `×${hp.depth}` : " сквозь"}`;
      });
      return ` · отверстий: ${shown.length} (${parts.join(", ")})`;
    })();
    const filletNow = filletParam();
    const filletEdgesNow = filletEdgesParam();
    const filletRadiiNow = filletEdgeRadiiParam();
    // Скругление затронуто и глобальным радиусом, и выбором рёбер с
    // радиусами (переменный радиус — приоритет над полем).
    const filletOn = filletNow > 0 || filletEdgesNow.length > 0;
    const radiiUniform =
      filletRadiiNow.length > 0 && filletRadiiNow.every(r => Math.abs(r - filletRadiiNow[0]) < 1e-9);
    const filletNote = !filletOn
      ? ""
      : filletRadiiNow.length > 0 && filletEdgesNow.length > 0
        ? radiiUniform
          ? ` · скругление r${filletRadiiNow[0]} (${filletEdgesNow.length} рёбер)`
          : ` · скругление по рёбрам (${filletEdgesNow.map((e, k) => `${e}: r${filletRadiiNow[k] ?? filletNow}`).join(", ")})`
        : ` · скругление r${filletNow}${filletEdgesNow.length > 0 ? ` (${filletEdgesNow.length} рёбер)` : " (все рёбра)"}`;
    const chamferNow = chamferParam();
    const chamferNote = chamferNow > 0 ? ` · фаска ${chamferNow} мм` : "";
    const opText =
      op === "revolve"
        ? `вращение ${rv.angleDeg}°, ось ${rv.axis}${cutNote}${holeNote}${filletNote}${chamferNote}`
        : op === "loft"
          ? `лофт ${depth} мм${cutNote}`
          : `${depth} мм${cutNote}${holeNote}${filletNote}${chamferNote}`;
    setStatus(
      `Тело пересобрано: ${opText} · ${dofText}${warn.length ? ` · ⚠ ${warn.join("; ")}` : ""}`,
      "ok"
    );
  } catch (err) {
    if (live) return; // переходная ошибка при драге — держим последний призрак
    clearSolid();
    syncVisibility();
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }

  renderTree();
  renderReadout();
  updateActionButtons();
}

function rebuild(): void {
  cancelLiveGhost();
  rebuildCore();
  commitHistory();
}

// ---------------------------------------------------------------------------
// Файлы: новый / сохранить / открыть / STL
// ---------------------------------------------------------------------------

function currentProject(): ProjectDoc {
  return {
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "Новый проект", createdWith: "MechCraft CAD 1.2 Parametric Core" },
    material,
    drawing: {
      baseView: drawingBaseView,
      ...(drawingIsoEnabled ? { iso: true } : {}),
      scale: drawingScaleOverride,
      ...(drawingRa !== "" ? { ra: Number(drawingRa) } : {}),
      detailOn: drawingDetailOn,
      detailAnchor: drawingDetailAnchor,
      detailR: drawingDetailR,
      detailMult: drawingDetailMult === 4 ? 4 : 2,
      ...(drawingBomOn
        ? {
            bomOn: true,
            ...(drawingBomRows.length > 0 ? { bomRows: drawingBomRows.slice(0, 12) } : {})
          }
        : {}),
      ...(drawingTechOn
        ? {
            techOn: true,
            ...(drawingTechItems.length > 0
              ? { techItems: drawingTechItems.map(s => s.trim()).filter(Boolean).slice(0, 12) }
              : {})
          }
        : {})
    },
    sketches: [
      { id: "sketch-1", name: "Эскиз 1", ...sketchBase },
      ...(sketchCut ? [{ id: "sketch-2", name: "Эскиз 2 · вырез", ...sketchCut }] : []),
      ...sketchSections.map(e => ({
        id: e.nodeId,
        name: `Сечение ${e.nodeId.replace("section-", "")}`,
        ...e.sketch
      })),
      ...sketchGuides.map(e => ({
        id: e.nodeId,
        name: `Направляющая ${e.nodeId.replace("guide-", "")}`,
        ...e.sketch
      }))
    ],
    features: graph.nodes.map(n => ({ ...n, dependsOn: [...n.dependsOn] }))
  };
}

function download(blob: Blob, name: string): void {
  const bridge = (window as Window & { MechCraftAndroid?: { save: (name: string, mime: string, base64: string) => void } }).MechCraftAndroid;
  if (bridge) {
    if (blob.size > 24 * 1024 * 1024) {
      queueMicrotask(() => setStatus("Файл превышает ограничение Android-сборки 24 МиБ.", "error"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      const comma = value.indexOf(",");
      if (comma < 0) { setStatus("Не удалось подготовить файл.", "error"); return; }
      try { bridge.save(name, blob.type || "application/octet-stream", value.slice(comma + 1)); }
      catch { setStatus("Не удалось открыть сохранение Android.", "error"); }
    };
    reader.onerror = () => setStatus("Не удалось подготовить файл.", "error");
    reader.readAsDataURL(blob);
    queueMicrotask(() => setStatus("Выберите место для сохранения файла в Android.", "info"));
    return;
  }
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(anchor.href);
}

function newProject(): void {
  commitHistory(); // Предыдущий проект остаётся доступным через Undo в этом сеансе.
  if (mode === "drawing") setMode("model");
  cancelPending();
  sketchBase = createSketch();
  sketchCut = null;
  sketchSections = [];
  sketchGuides = [];
  drawingBaseView = "front";
  drawingIsoEnabled = false;
  drawingScaleOverride = null;
  drawingDetailOn = false;
  drawingDetailAnchor = 0;
  drawingDetailR = 12;
  drawingDetailMult = 2;
  drawingSectionY2 = null;
  drawingSectionXBend = null;
  drawingSectionLocalX = null;
  drawingSectionLocalY = null;
  drawingSectionLocalR = null;
  editingSectionIdx = null;
  editingGuideIdx = null;
  editingCut = false;
  sketch = sketchBase;
  graph = baseGraph();
  selection.clear();
  clearSolid();
  syncDepthInput();
  renderAll();
  syncVisibility();
  renderReadout();
  commitHistory();
  // Статус — последним: финальный commitHistory не должен затирать
  // понятное сообщение сырым счётчиком истории.
  setStatus("Новый проект. Предыдущий можно вернуть кнопкой отмены. Нарисуйте контур в режиме эскиза.");
}

function applyProject(doc: ProjectDoc, migratedFrom?: number): void {
  commitHistory(); // Открытие другого проекта можно отменить, пока приложение открыто.
  if (mode === "drawing") setMode("model");
  cancelPending();
  material = doc.material && MATERIALS[doc.material] ? doc.material : "PLA";
  materialSelect.value = material;
  // Настройки чертежа: отсутствие в файле — значения по умолчанию.
  drawingBaseView = doc.drawing?.baseView ?? "front";
  drawingIsoEnabled = doc.drawing?.iso === true;
  drawingScaleOverride =
    typeof doc.drawing?.scale === "number" && Number.isFinite(doc.drawing.scale)
      ? doc.drawing.scale
      : null;
  drawingRa =
    typeof doc.drawing?.ra === "number" && doc.drawing.ra > 0
      ? String(doc.drawing.ra)
      : "";
  drawingBomOn = doc.drawing?.bomOn === true;
  drawingBomRows = (doc.drawing?.bomRows ?? []).map(r => ({ name: r.name, qty: r.qty, note: r.note ?? "" }));
  drawingTechOn = doc.drawing?.techOn === true;
  drawingTechItems = (doc.drawing?.techItems ?? []).map(s => String(s)).slice(0, 12);
  if (drawingTechItems.length > 0) renderTechList();
  drawingDetailOn = doc.drawing?.detailOn === true;
  drawingDetailAnchor =
    typeof doc.drawing?.detailAnchor === "number" && Number.isFinite(doc.drawing.detailAnchor)
      ? Math.max(0, doc.drawing.detailAnchor)
      : 0;
  drawingDetailR =
    typeof doc.drawing?.detailR === "number" && Number.isFinite(doc.drawing.detailR) && doc.drawing.detailR >= 3
      ? Math.min(60, doc.drawing.detailR)
      : 12;
  drawingDetailMult = doc.drawing?.detailMult === 4 ? 4 : 2;
  const sketchDoc = doc.sketches[0];
  sketchBase = sketchDoc
    ? {
        points: sketchDoc.points.map(p => ({ ...p })),
        lines: sketchDoc.lines.map(l => ({ ...l })),
        circles: sketchDoc.circles.map(c => ({ ...c })),
        arcs: (sketchDoc.arcs ?? []).map(a => ({ ...a })),
        splines: (sketchDoc.splines ?? []).map(s => ({ ...s, points: [...s.points] })),
        superellipses: (sketchDoc.superellipses ?? []).map(s => ({ ...s })),
        constraints: sketchDoc.constraints.map(c => ({ ...c, targets: [...c.targets] }))
      }
    : createSketch();
  const cutDoc = doc.sketches.find(s => s.id === "sketch-2") ?? doc.sketches[1];
  sketchCut = cutDoc
    ? {
        points: cutDoc.points.map(p => ({ ...p })),
        lines: cutDoc.lines.map(l => ({ ...l })),
        circles: cutDoc.circles.map(c => ({ ...c })),
        arcs: (cutDoc.arcs ?? []).map(a => ({ ...a })),
        splines: (cutDoc.splines ?? []).map(s => ({ ...s, points: [...s.points] })),
        superellipses: (cutDoc.superellipses ?? []).map(s => ({ ...s })),
        constraints: cutDoc.constraints.map(c => ({ ...c, targets: [...c.targets] }))
      }
    : null;
  sketchSections = doc.sketches
    .filter(sd => sd.id.startsWith("section-"))
    .map(sd => ({
      sketch: {
        points: sd.points.map(q => ({ ...q })),
        lines: sd.lines.map(l => ({ ...l })),
        circles: sd.circles.map(c => ({ ...c })),
        arcs: (sd.arcs ?? []).map(a => ({ ...a })),
        splines: (sd.splines ?? []).map(q => ({ ...q, points: [...q.points] })),
        superellipses: (sd.superellipses ?? []).map(q => ({ ...q })),
        constraints: sd.constraints.map(c => ({ ...c, targets: [...c.targets] }))
      },
      nodeId: sd.id
    }));
  sketchGuides = doc.sketches
    .filter(sd => sd.id.startsWith("guide-"))
    .map(sd => ({
      sketch: {
        points: sd.points.map(q => ({ ...q })),
        lines: sd.lines.map(l => ({ ...l })),
        circles: sd.circles.map(c => ({ ...c })),
        arcs: (sd.arcs ?? []).map(a => ({ ...a })),
        splines: (sd.splines ?? []).map(q => ({ ...q, points: [...q.points] })),
        superellipses: (sd.superellipses ?? []).map(q => ({ ...q })),
        constraints: sd.constraints.map(c => ({ ...c, targets: [...c.targets] }))
      },
      nodeId: sd.id
    }));
  editingSectionIdx = null;
  editingGuideIdx = null;
  editingCut = false;
  sketch = sketchBase;
  let nodes = doc.features.map(n => ({ ...n, dependsOn: [...n.dependsOn] }));
  if (!nodes.some(n => n.kind === "sketch")) {
    nodes = [
      { id: "sketch-1", kind: "sketch", label: "Эскиз 1", parameters: {}, dependsOn: [], suppressed: false },
      ...nodes
    ];
  }
  if (!nodes.some(n => n.kind === "extrude" || n.kind === "body")) {
    nodes.push({
      id: "extrude-1",
      kind: "extrude",
      label: "Выдавливание",
      parameters: { depth: 12 },
      dependsOn: [nodes.find(n => n.kind === "sketch")?.id ?? "sketch-1"],
      suppressed: false
    });
  }
  // Нормализуем legacy body → extrude и достраиваем зависимости
  const sketchId = nodes.find(n => n.kind === "sketch")?.id ?? "sketch-1";
  nodes = nodes.map(n =>
    n.kind === "body"
      ? {
          ...n,
          kind: "extrude",
          label: "Выдавливание",
          parameters: { depth: Number(n.parameters.depth) || 12 },
          dependsOn: n.dependsOn.length > 0 ? n.dependsOn : [sketchId]
        }
      : n
  );
  nodes = nodes.map(n =>
    n.kind === "extrude" && n.dependsOn.length === 0
      ? { ...n, dependsOn: [sketchId] }
      : n
  );
  // Нормализация выреза: узел cut и эскиз-2 существуют только вместе
  const hasCutNode = nodes.some(n => n.kind === "cut");
  const extrudeId = nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  if (sketchCut && !hasCutNode) {
    nodes.push({
      id: "cut-1",
      kind: "cut",
      label: "Вырез",
      parameters: {},
      dependsOn: [extrudeId],
      suppressed: false
    });
  } else if (!sketchCut && hasCutNode) {
    nodes = nodes.filter(n => n.kind !== "cut");
  } else if (hasCutNode) {
    nodes = nodes.map(n =>
      n.kind === "cut" && n.dependsOn.length === 0 ? { ...n, dependsOn: [extrudeId] } : n
    );
  }
  graph = { nodes };
  selection.clear();
  syncDepthInput();
  renderAll();
  rebuild();
  fitModelView();
  setStatus(
    migratedFrom
      ? `Проект открыт (миграция схемы v${migratedFrom} → v2).`
      : "Проект открыт.",
    "ok"
  );
}

// ---------------------------------------------------------------------------
// Указатели: выбор, перетаскивание, создание
// ---------------------------------------------------------------------------

function updatePreview(): void {
  previewLine.visible = false;
  previewRect.visible = false;
  previewCircle.visible = false;
  previewArc.visible = false;
  previewSpline.visible = false;
  if (mode !== "sketch" || !cursorWorld) return;
  const w = cursorWorld;

  if (tool === "line" && lastChainId) {
    const p = findPoint(sketch, lastChainId);
    if (p) {
      setPositions(previewLine, [[p.x, p.y, 0], [w.x, w.y, 0]]);
      previewLine.visible = true;
    }
    return;
  }
  if (tool === "rect" && rectFirst) {
    setPositions(previewRect, [
      [rectFirst.x, rectFirst.y, 0],
      [w.x, rectFirst.y, 0],
      [w.x, w.y, 0],
      [rectFirst.x, w.y, 0],
      [rectFirst.x, rectFirst.y, 0]
    ]);
    previewRect.visible = true;
    return;
  }
  if (tool === "circle" && circleCenterId) {
    const center = findPoint(sketch, circleCenterId);
    if (center) {
      const r = Math.hypot(w.x - center.x, w.y - center.y);
      const pts: Array<[number, number, number]> = [];
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        pts.push([center.x + r * Math.cos(a), center.y + r * Math.sin(a), 0]);
      }
      setPositions(previewCircle, pts);
      previewCircle.visible = true;
    }
  }
  if (tool === "arc" && arcStartId && arcEndId) {
    const pa = findPoint(sketch, arcStartId);
    const pb = findPoint(sketch, arcEndId);
    if (pa && pb) {
      const poly = arcPolyline([pa.x, pa.y], [w.x, w.y], [pb.x, pb.y]);
      if (poly) {
        setPositions(previewArc, poly.map(([x, y]) => [x, y, 0] as [number, number, number]));
        previewArc.visible = true;
      }
    }
  }
  if (tool === "superellipse" && seCenterId) {
    const center = findPoint(sketch, seCenterId);
    if (center) {
      const rawN = Number(el<HTMLInputElement>("#seExponent").value);
      const n = Number.isFinite(rawN) && rawN >= 1 ? Math.min(rawN, 20) : 4;
      const poly = superellipsePolyline(
        center.x,
        center.y,
        Math.max(Math.abs(w.x - center.x), 0.5),
        Math.max(Math.abs(w.y - center.y), 0.5),
        n,
        96
      );
      if (poly) {
        setPositions(previewSuperellipse, poly.map(([x, y]) => [x, y, 0] as [number, number, number]));
        previewSuperellipse.visible = true;
      }
    }
  }
  if ((tool === "spline" || tool === "bspline") && splinePts.length > 0) {
    const coords: Array<[number, number]> = [];
    for (const id of splinePts) {
      const p = findPoint(sketch, id);
      if (p) coords.push([p.x, p.y]);
    }
    coords.push([w.x, w.y]);
    const poly =
      splineCtl
        ? coords.length >= 4
          ? splineControlPolyline(coords)
          : null
        : coords.length >= 3
          ? splinePolyline(coords)
          : null;
    const line = poly ?? coords;
    setPositions(previewSpline, line.map(([x, y]) => [x, y, 0] as [number, number, number]));
    previewSpline.visible = true;
  }
}

function setPositions(obj: THREE.Line | THREE.LineLoop, pts: Array<[number, number, number]>): void {
  const attr = obj.geometry.getAttribute("position") as THREE.BufferAttribute;
  pts.forEach((p, i) => attr.setXYZ(i, p[0], p[1], p[2]));
  attr.needsUpdate = true;
}

renderer.domElement.addEventListener("pointerdown", e => {
  if (mode === "model" && (edgePickMode || measureMode)) {
    if (e.button === 0) downPos = { x: e.clientX, y: e.clientY };
    return;
  }
  if (mode !== "sketch") return;
  if (e.pointerType === "touch") {
    activeSketchTouches.add(e.pointerId);
    if (activeSketchTouches.size > 1) {
      pinchInProgress = true;
      if (dragState?.moved) rebuild();
      downPos = null;
      dragState = null;
      return;
    }
    if (pinchInProgress) return;
  }
  if (e.button !== 0) return;
  const pos = screenPos(e);
  downPos = { x: e.clientX, y: e.clientY };
  if (tool === "select") {
    const hit = pickPoint(pos.x, pos.y);
    if (hit) {
      dragState = { id: hit, moved: false, startX: e.clientX, startY: e.clientY };
    }
  }
});

window.addEventListener("pointermove", e => {
  if (e.pointerType === "touch" && pinchInProgress) return;
  const pos = screenPos(e);
  cursorWorld = unprojectToPlane(pos.x, pos.y);

  if (dragState) {
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) > 4) dragState.moved = true;
    if (dragState.moved && cursorWorld) {
      movePoint(dragState.id, cursorWorld);
    }
    return;
  }
  if (mode === "sketch") updatePreview();
});

window.addEventListener("pointerup", e => {
  if (e.pointerType === "touch") {
    activeSketchTouches.delete(e.pointerId);
    if (pinchInProgress) {
      if (activeSketchTouches.size === 0) pinchInProgress = false;
      return;
    }
  }
  if (e.button !== 0) return;
  // Клики вне канваса (панели, тулбар) не должны попадать в обработчик эскиза.
  if (downPos === null) return;
  // Выбор ребра в 3D-виде: клик без перетаскивания.
  if (mode === "model" && measureMode) {
    const movedPx = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    downPos = null;
    if (movedPx > 5 || !currentMeshData) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    measureRaycaster.setFromCamera(ndc, camera);
    if (!solidMesh) return;
    const hits = measureRaycaster.intersectObject(solidMesh, false);
    if (hits.length === 0) {
      setStatus("Измерение: мимо тела — кликните по детали.", "error");
      return;
    }
    const hit = hits[0];
    const face = hit.face;
    if (!face) return;
    const posAttr = solidMesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    let snap: THREE.Vector3 | null = null;
    let bestD = Infinity;
    for (const vi of [face.a, face.b, face.c]) {
      const q = new THREE.Vector3().fromBufferAttribute(posAttr, vi);
      const d = q.distanceTo(hit.point);
      if (d < bestD) {
        bestD = d;
        snap = q;
      }
    }
    if (!snap) return;
    if (!measureA) {
      measureA = snap;
      const size = measureMarkerSize();
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(size, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xff9d9d })
      );
      m.position.copy(snap);
      scene.add(m);
      measureMarkers.push(m);
      setStatus("Измерение: укажите вторую вершину.", "ok");
    } else {
      applyMeasurePair(measureA, snap);
      measureA = null;
    }
    return;
  }
  if (mode === "model" && edgePickMode) {
    const movedPx = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    downPos = null;
    if (movedPx > 5 || !currentMeshData) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    edgeRaycaster.setFromCamera(ndc, camera);
    if (!solidMesh) return;
    const hits = edgeRaycaster.intersectObject(solidMesh, false);
    if (hits.length === 0) {
      setStatus("Выбор рёбер: мимо тела — кликните по ребру детали.", "error");
      return;
    }
    const hit = hits[0].point;
    let bestIdx = -1;
    let bestDist = Infinity;
    edgePolylinesCache.forEach((poly, idx) => {
      for (const q of poly) {
        const d = Math.hypot(q[0] - hit.x, q[1] - hit.y, q[2] - hit.z);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      }
    });
    if (bestIdx < 0) return;
    const sel = filletEdgesParam();
    const radii = filletEdgeRadiiParam();
    const adding = !sel.includes(bestIdx);
    let addedR = 0;
    if (adding) {
      // Переменный радиус: в момент клика радиус берётся из поля «Скругление»
      // и сохраняется за ребром (радиусы рёбер — приоритет над общим полем).
      const rNow = filletParam();
      if (!(rNow > 0)) {
        setStatus(
          "Скругление рёбер: задайте радиус в поле «Скругление, мм» — он станет радиусом выбранного ребра.",
          "error"
        );
        return;
      }
      sel.push(bestIdx);
      radii.push(rNow);
      addedR = rNow;
    } else {
      const pos = sel.indexOf(bestIdx);
      if (pos >= 0) {
        sel.splice(pos, 1);
        radii.splice(pos, 1);
      }
    }
    const pairs = sel
      .map((idx, k) => ({ idx, r: radii[k] ?? filletParam() }))
      .sort((a, b) => a.idx - b.idx);
    const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id;
    if (!extrudeId) return;
    // Радиусы пишутся всегда (пустая строка при пустом выборе) — параллельные
    // массивы не остаются «повисшими» после снятия последнего ребра.
    graph = updateParameters(graph, extrudeId, {
      filletEdges: pairs.map(p => p.idx).join(","),
      filletEdgeRadii: pairs.map(p => p.r).join(",")
    });
    renderSelectedEdges();
    rebuild();
    renderAll();
    setStatus(
      `Скругление рёбер: ${adding ? `добавлено ребро ${bestIdx} (r=${addedR})` : `снято ребро ${bestIdx}`}, выбрано ${pairs.length} из ${edgePolylinesCache.length}.`,
      "ok"
    );
    return;
  }
  const pos = screenPos(e);
  const world = unprojectToPlane(pos.x, pos.y);

  if (dragState) {
    const { id, moved } = dragState;
    dragState = null;
    downPos = null;
    if (moved) {
      const snapped = snapDraggedPoint(id);
      rebuild();
      if (snapped) renderConstraints();
    } else {
      if (e.shiftKey || (e.pointerType === "touch" && touchMulti)) {
        if (selection.has(id)) selection.delete(id);
        else selection.add(id);
      } else {
        selection.clear();
        selection.add(id);
      }
      updateActionButtons();
      updateOverlay();
    }
    return;
  }

  if (mode !== "sketch" || !world) {
    downPos = null;
    return;
  }
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 4) {
    downPos = null;
    return; // это было панорамирование/другое действие
  }
  downPos = null;
  handleToolClick(pos.x, pos.y, world, e.shiftKey || (e.pointerType === "touch" && touchMulti));
});

window.addEventListener("pointercancel", e => {
  if (e.pointerType !== "touch") return;
  activeSketchTouches.delete(e.pointerId);
  if (dragState?.moved) rebuild();
  dragState = null;
  downPos = null;
  if (activeSketchTouches.size === 0) pinchInProgress = false;
});

renderer.domElement.addEventListener("contextmenu", e => {
  e.preventDefault();
  if (chainStartId) finishChain();
  else if ((tool === "spline" || tool === "bspline") && splinePts.length >= (splineCtl ? 4 : 3)) commitSpline();
  else cancelPending();
});

renderer.domElement.addEventListener("dblclick", e => {
  if (mode === "sketch" && (tool === "spline" || tool === "bspline")) {
    e.preventDefault();
    commitSpline();
  }
});

window.addEventListener("keydown", e => {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT"))
    return;

  // Комбинации с Ctrl/Cmd
  if (e.ctrlKey || e.metaKey) {
    if (e.code === "KeyZ") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (e.code === "KeyY") {
      e.preventDefault();
      redo();
    } else if (e.code === "KeyS") {
      e.preventDefault();
      saveProject();
    } else if (e.code === "KeyO") {
      e.preventDefault();
      fileInput.click();
    }
    return;
  }

  if (e.key === "Escape") {
    if (measureMode) {
      exitMeasureMode();
      setStatus("Измерение завершено.", "ok");
      return;
    }
    if (mode === "drawing") {
      setMode("model");
      return;
    }
    if (chainStartId) finishChain();
    else if ((tool === "spline" || tool === "bspline") && splinePts.length >= (splineCtl ? 4 : 3)) commitSpline();
    else cancelPending();
    if (tool !== "select") setTool("select");
  } else if (e.key === "Delete" || e.key === "Backspace") {
    if (mode === "sketch" && selection.size > 0) {
      e.preventDefault();
      deleteSelection();
    }
  } else if (e.key === "Enter" && mode === "sketch" && (tool === "spline" || tool === "bspline")) {
    e.preventDefault();
    commitSpline();
  } else if (e.code === "Digit2") {
    setMode("sketch");
  } else if (e.code === "Digit3") {
    setMode("model");
  } else if (e.code === "KeyF") {
    if (mode === "sketch") fitSketchView();
    else fitModelView();
  }
});

// ---------------------------------------------------------------------------
// Панель инструментов: обработчики
// ---------------------------------------------------------------------------

el<HTMLButtonElement>("#addCut").addEventListener("click", () => {
  if (sketchCut) return;
  sketchCut = createSketch();
  const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  graph = addFeature(graph, {
    id: "cut-1",
    kind: "cut",
    label: "Вырез",
    parameters: {},
    dependsOn: [extrudeId],
    suppressed: false
  });
  setActiveSketch(true);
  rebuild();
  setMode("sketch");
  setStatus(
    "Нарисуйте контур выреза — по умолчанию вырез сквозной; глубину кармана задайте справа. Нажмите «3D модель».",
    "ok"
  );
});
el<HTMLButtonElement>("#addSection").addEventListener("click", () => {
  if (currentOp() !== "loft") return;
  const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  const depth = extrudeDepth();
  const idx = sketchSections.length;
  const z = Math.round(((idx + 1) * depth / (idx + 2)) * 100) / 100;
  const nodeId = `section-${idx + 1}`;
  let k = sketchSections.length + 1;
  let unique = nodeId;
  while (graph.nodes.some(n => n.id === unique)) unique = `section-${++k}`;
  sketchSections.push({ sketch: createSketch(), nodeId: unique });
  graph = insertFeature(
    graph,
    {
      id: unique,
      kind: "section",
      label: `Сечение ${k}`,
      parameters: { z },
      dependsOn: [extrudeId],
      suppressed: false
    },
    graph.nodes.find(n => n.kind === "cut")?.id ?? extrudeId
  );
  setActiveSketch(false, sketchSections.length - 1);
  rebuild();
  setMode("sketch");
  setStatus(`Сечение ${k} на z=${z} мм: нарисуйте замкнутый контур.`, "ok");
});
el<HTMLButtonElement>("#addGuide").addEventListener("click", () => {
  if (currentOp() !== "loft") return;
  const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  let idx = 1;
  while (graph.nodes.some(n => n.id === `guide-${idx}`)) idx++;
  const k = sketchGuides.length + 1;
  sketchGuides.push({ sketch: createSketch(), nodeId: `guide-${idx}` });
  graph = insertFeature(
    graph,
    {
      id: `guide-${idx}`,
      kind: "guide",
      label: `Направляющая ${k}`,
      parameters: { plane: "xz" },
      dependsOn: [extrudeId],
      suppressed: false
    },
    graph.nodes.find(n => n.kind === "cut")?.id ?? extrudeId
  );
  setActiveSketch(false, null, sketchGuides.length - 1);
  rebuild();
  setMode("sketch");
  setStatus(
    `Направляющая ${k} (XZ): вертикальная ось эскиза — высота детали. Нарисуйте ломаную от z=0 до z=${extrudeDepth()} мм; серые колонны — вершины нижнего сечения, привяжите старт к одной из них.`,
    "ok"
  );
});

el<HTMLButtonElement>("#addHole").addEventListener("click", () => {
  const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  let idx = 1;
  while (graph.nodes.some(n => n.id === `hole-${idx}`)) idx++;
  const p = defaultHoleParams(idx - 1);
  // Вставка в историю после последнего шага группы отверстий (или после
  // выреза/выдавливания, если отверстий ещё нет); ↑/↓ в дереве меняют позицию.
  const lastHole = [...graph.nodes].reverse().find(n => n.kind === "hole");
  const anchor = lastHole?.id ?? graph.nodes.find(n => n.kind === "cut")?.id ?? extrudeId;
  graph = insertFeature(
    graph,
    {
      id: `hole-${idx}`,
      kind: "hole",
      label: `Отверстие ${idx}`,
      parameters: { x: p.x, y: p.y, d: p.d, depth: 0 },
      dependsOn: [extrudeId],
      suppressed: false
    },
    anchor
  );
  renderAll();
  rebuild();
  setStatus(
    `Отверстие №${idx} добавлено (Ø${p.d}, насквозь) — задайте X, Y, Ø и глубину в списке справа (0 — насквозь).`,
    "ok"
  );
});

el<HTMLButtonElement>("#addPattern").addEventListener("click", () => {
  const extrudeId = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body")?.id ?? "extrude-1";
  const srcHole = [...graph.nodes].reverse().find(n => n.kind === "hole" && !n.suppressed);
  const srcCut = graph.nodes.find(n => n.kind === "cut" && !n.suppressed);
  const source = srcHole?.id ?? srcCut?.id ?? "";
  if (!source) {
    setStatus("Массив: сначала добавьте отверстие или вырез.", "error");
    return;
  }
  let idx = 1;
  while (graph.nodes.some(n => n.id === `pattern-${idx}`)) idx++;
  const lastPattern = [...graph.nodes].reverse().find(n => n.kind === "pattern");
  const anchorId = lastPattern?.id ?? srcHole?.id ?? srcCut?.id ?? extrudeId;
  graph = insertFeature(
    graph,
    {
      id: `pattern-${idx}`,
      kind: "pattern",
      label: `Массив ${idx}`,
      parameters: { source, kind: "linear", dx: 15, dy: 0, cx: 0, cy: 0, angleDeg: 90, count: 3, skip: "" },
      dependsOn: [extrudeId],
      suppressed: false
    },
    anchorId
  );
  renderAll();
  rebuild();
  setStatus(
    `Массив №${idx} добавлен (линейный, 3 экземпляра, источник ${source.startsWith("hole") ? srcHole?.label ?? "" : "вырез"}) — настройте параметры справа.`,
    "ok"
  );
});
el<HTMLButtonElement>("#touchMulti").addEventListener("click", () => {
  touchMulti = !touchMulti;
  el<HTMLButtonElement>("#touchMulti").setAttribute("aria-pressed", String(touchMulti));
  setStatus(touchMulti ? "Мультивыбор включён: касайтесь нескольких объектов." : "Мультивыбор выключен.");
});
el<HTMLButtonElement>("#touchFinish").addEventListener("click", () => {
  if (mode !== "sketch") return;
  if (tool === "spline") commitSpline();
  else if (chainStartId) { finishChain(); setStatus("Цепочка завершена.", "ok"); }
  else setStatus("Нет цепочки для завершения.");
});
el<HTMLButtonElement>("#touchCancel").addEventListener("click", () => {
  if (mode !== "sketch") return;
  cancelPending();
  setTool("select");
  setStatus("Текущий инструмент отменён.");
});

el<HTMLButtonElement>("#modeModel").addEventListener("click", () => setMode("model"));
el<HTMLButtonElement>("#modeSketch").addEventListener("click", () => setMode("sketch"));

document.querySelectorAll<HTMLButtonElement>("button[data-tool]").forEach(btn => {
  btn.addEventListener("click", () => {
    const tool = btn.dataset.tool;
    if (tool === "select" || tool === "line" || tool === "rect" || tool === "circle" || tool === "arc" || tool === "spline" || tool === "bspline")
      setTool(tool);
  });
});

/** Разбор формулы из поля ввода: ошибки парсера идут в статус. */
function formulaFromInput(id: string): ((t: number) => number) | null {
  const res = parseFormula(el<HTMLInputElement>(id).value);
  if (!res.ok) {
    setStatus(res.error, "error");
    return null;
  }
  return res.fn;
}

/** «Кривая по формуле»: сэмплы X(t), Y(t) → замкнутый/разомкнутый сплайн эскиза. */
function actionFormulaCurve(): void {
  if (mode !== "sketch") {
    setStatus("Кривая по формуле строится в эскизе — перейдите в режим «Эскиз».", "error");
    return;
  }
  const fx = formulaFromInput("#fcurveX");
  const fy = formulaFromInput("#fcurveY");
  const ft0 = formulaFromInput("#fcurveT0");
  const ft1 = formulaFromInput("#fcurveT1");
  if (!fx || !fy || !ft0 || !ft1) return;
  const t0 = ft0(0);
  const t1 = ft1(0);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
    setStatus("Кривая по формуле: границы t должны быть конечными числами.", "error");
    return;
  }
  const n = Math.round(Number(el<HTMLInputElement>("#fcurveN").value));
  if (!Number.isFinite(n) || n < 4 || n > 2000) {
    setStatus("Кривая по формуле: число точек от 4 до 2000.", "error");
    return;
  }
  const closed = el<HTMLInputElement>("#fcurveClosed").checked;
  const res = sampleFormula(fx, fy, t0, t1, n, closed);
  if (!res.ok) {
    setStatus(res.error, "error");
    return;
  }
  const ids: string[] = [];
  for (const [x, y] of res.points) {
    const id = nextId("p");
    sketch.points.push({ id, x, y, fixed: sketch.points.length === 0 || undefined });
    ids.push(id);
  }
  sketch.splines = sketch.splines ?? [];
  sketch.splines.push({ id: nextId("sp"), points: ids, closed });
  rebuild();
  const first = res.points[0];
  const last = res.points[res.points.length - 1];
  const gap = closed ? 0 : Math.hypot(first[0] - last[0], first[1] - last[1]);
  setStatus(
    closed
      ? `Кривая по формуле: ${res.points.length} точек, замкнута — контур готов к выдавливанию.`
      : `Кривая по формуле: ${res.points.length} точек, разомкнута (зазор концов ${gap.toFixed(2)} мм) — замкните контур линиями для выдавливания.`,
    "ok"
  );
}

el<HTMLButtonElement>("#fcurveBuild").addEventListener("click", actionFormulaCurve);

el<HTMLButtonElement>("#cDistance").addEventListener("click", actionDistance);
el<HTMLButtonElement>("#cRadius").addEventListener("click", actionRadius);
el<HTMLButtonElement>("#cHoriz").addEventListener("click", () => actionHorizontalVertical("horizontal"));
el<HTMLButtonElement>("#cVert").addEventListener("click", () => actionHorizontalVertical("vertical"));
el<HTMLButtonElement>("#cCoinc").addEventListener("click", actionCoincident);
el<HTMLButtonElement>("#cTangent").addEventListener("click", actionTangent);
el<HTMLButtonElement>("#cParallel").addEventListener("click", actionParallel);
el<HTMLButtonElement>("#cPerp").addEventListener("click", actionPerpendicular);
el<HTMLButtonElement>("#cSymmetric").addEventListener("click", actionSymmetric);
el<HTMLButtonElement>("#cEqual").addEventListener("click", actionEqual);
el<HTMLButtonElement>("#cMidpoint").addEventListener("click", actionMidpoint);
el<HTMLButtonElement>("#cAngle").addEventListener("click", actionAngle);
el<HTMLButtonElement>("#cFix").addEventListener("click", actionFix);
el<HTMLButtonElement>("#cDelete").addEventListener("click", deleteSelection);

depthInput.addEventListener("input", () => {
  const value = Number(depthInput.value);
  if (!Number.isFinite(value) || value <= 0) return;
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  graph = updateParameters(graph, node.id, { depth: value });
  rebuild();
});

el<HTMLButtonElement>("#measureBtn").addEventListener("click", () => {
  if (measureMode) {
    exitMeasureMode();
    setStatus("Измерение завершено.", "ok");
  } else {
    enterMeasureMode();
  }
});

el<HTMLButtonElement>("#filletEdgesBtn").addEventListener("click", () => {
  if (edgePickMode) {
    exitEdgePickMode();
    setStatus(
      filletEdgesParam().length > 0
        ? `Выбор рёбер завершён: скругление затронет ${filletEdgesParam().length} рёбер.`
        : "Выбор рёбер завершён: индексы пусты — скруглятся все рёбра.",
      "ok"
    );
    renderAll();
  } else {
    enterEdgePickMode();
  }
});

el<HTMLSelectElement>("#guidePlane").addEventListener("change", () => {
  if (editingGuideIdx === null) return;
  const entry = sketchGuides[editingGuideIdx];
  const node = entry ? graph.nodes.find(n => n.id === entry.nodeId) : null;
  if (!node) return;
  node.parameters.plane = el<HTMLSelectElement>("#guidePlane").value === "yz" ? "yz" : "xz";
  rebuild();
  if (!statusEl.classList.contains("error")) {
    setStatus(
      `Направляющая: плоскость ${node.parameters.plane === "yz" ? "YZ (ведёт y)" : "XZ (ведёт x)"}.`,
      "ok"
    );
  }
});

el<HTMLInputElement>("#sectionZ").addEventListener("change", () => {
  if (editingSectionIdx === null) return;
  const entry = sketchSections[editingSectionIdx];
  const node = entry ? graph.nodes.find(n => n.id === entry.nodeId) : null;
  if (!node) return;
  const depth = extrudeDepth();
  const z = Number(el<HTMLInputElement>("#sectionZ").value);
  if (!Number.isFinite(z)) return;
  node.parameters.z = Math.max(0.1, Math.min(depth - 0.1, z));
  rebuild();
  setStatus(`Сечение: z=${node.parameters.z} мм.`, "ok");
});
taperInput.addEventListener("input", () => {
  const value = Number(taperInput.value);
  if (!Number.isFinite(value) || value < 0 || value > 80) return;
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  graph = updateParameters(graph, node.id, { taper: value });
  rebuild();
});

opPrism.addEventListener("click", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node || currentOp() === "prism") return;
  graph = updateParameters(graph, node.id, { operation: "prism" });
  rebuild();
});

opRevolve.addEventListener("click", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node || currentOp() === "revolve") return;
  graph = updateParameters(graph, node.id, { operation: "revolve" });
  rebuild();
});

opLoft.addEventListener("click", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node || currentOp() === "loft") return;
  graph = updateParameters(graph, node.id, { operation: "loft" });
  rebuild();
  if (!sketchCut) {
    setStatus("Лофт: нарисуйте нижний профиль в Эскизе 1, затем «+ Верхний профиль» — контур в Эскизе 2.", "ok");
  }
});

revolveAxis.addEventListener("change", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  graph = updateParameters(graph, node.id, {
    revolveAxis: revolveAxis.value === "x" ? "x" : "y",
  });
  rebuild();
});

revolveAngle.addEventListener("input", () => {
  const value = Number(revolveAngle.value);
  if (!Number.isFinite(value) || value <= 0 || value > 360) return;
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  graph = updateParameters(graph, node.id, { revolveAngle: value });
  rebuild();
});

filletInput.addEventListener("input", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  const value = Number(filletInput.value);
  graph = updateParameters(graph, node.id, {
    fillet: Number.isFinite(value) && value > 0 ? value : 0,
  });
  rebuild();
});
chamferInput.addEventListener("input", () => {
  const node = graph.nodes.find(n => n.kind === "extrude" || n.kind === "body");
  if (!node) return;
  const value = Number(chamferInput.value);
  graph = updateParameters(graph, node.id, {
    chamfer: Number.isFinite(value) && value > 0 ? value : 0,
  });
  rebuild();
});
cutDepthInput.addEventListener("input", () => {
  const node = graph.nodes.find(n => n.kind === "cut");
  if (!node) return;
  const value = Number(cutDepthInput.value);
  graph = updateParameters(graph, node.id, {
    cutDepth: Number.isFinite(value) && value > 0 ? value : 0,
  });
  rebuild();
});

function updateHoleParam(id: string, key: "x" | "y" | "d" | "depth" | "threadNominal", value: number): void {
  const node = graph.nodes.find(n => n.id === id && n.kind === "hole");
  if (!node) return;
  graph = updateParameters(graph, node.id, { [key]: value });
  rebuild();
}

function removeHoleById(id: string): void {
  const res = removeFeature(graph, id);
  if (!res.removed) {
    setStatus(res.reason ?? "Нельзя удалить операцию", "error");
    return;
  }
  graph = res.graph;
  rebuild();
  setStatus("Отверстие удалено.", "ok");
}

holeList.addEventListener("input", e => {
  const t = e.target as HTMLInputElement | null;
  if (!t?.dataset.hid || !t.dataset.hk) return;
  const key = t.dataset.hk;
  if (key !== "x" && key !== "y" && key !== "d" && key !== "depth") return;
  // Пустое поле глубины — «сквозь» (0), как у глубины выреза.
  if (key === "depth" && t.value.trim() === "") {
    updateHoleParam(t.dataset.hid, "depth", 0);
    return;
  }
  const v = Number(t.value);
  if (!Number.isFinite(v)) return;
  if (key === "d" && v <= 0) return;
  if (key === "depth" && v < 0) return;
  updateHoleParam(t.dataset.hid, key, v);
});
holeList.addEventListener("click", e => {
  const t = e.target as HTMLElement | null;
  const delId = t?.closest<HTMLElement>("[data-holedel]")?.dataset.holedel;
  if (delId) removeHoleById(delId);
});

// Резьба отверстия (ГОСТ 2.311): параметр узла hole threadNominal (0 — нет).
holeList.addEventListener("change", e => {
  const t = e.target as HTMLSelectElement | null;
  if (!t?.dataset.hsel) return;
  const v = Number(t.value);
  updateHoleParam(t.dataset.hsel, "threadNominal", Number.isFinite(v) && v > 0 ? v : 0);
});

// ── Спецификация (ГОСТ 2.106): тумблер, редактор позиций, автозаполнение ──
const bomEditor = el<HTMLDivElement>("#bomEditor");
const bomList = el<HTMLDivElement>("#bomList");
const bomEscape = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Автозаполнение спецификации: деталь + группы отверстий/резьб (Ø/М, глубина). */
function autoFillBomRows(): Array<{ name: string; qty: number; note: string }> {
  const groups = new Map<string, { name: string; qty: number }>();
  for (const n of graph.nodes) {
    if (n.kind !== "hole" || n.suppressed) continue;
    try {
      const hp = holeParamsOf(n);
      if (hp.threadNominal > 0 && hp.d >= hp.threadNominal) continue; // резьба неприменима
      const depthKey = hp.depth > 0 ? `гл.${hp.depth}` : "сквозное";
      const key = hp.threadNominal > 0 ? `М${hp.threadNominal}|${hp.depth}` : `Ø${hp.d}|${hp.depth}`;
      const name =
        hp.threadNominal > 0
          ? `Отверстие М${hp.threadNominal}, ${depthKey}`
          : `Отверстие Ø${hp.d}, ${depthKey}`;
      const g = groups.get(key) ?? { name, qty: 0 };
      g.qty += 1;
      groups.set(key, g);
    } catch {
      // некорректное отверстие — в спецификацию не попадает
    }
  }
  return [
    { name: "Деталь", qty: 1, note: "" },
    ...[...groups.values()].map(g => ({ name: g.name, qty: g.qty, note: "" }))
  ];
}
/** Список позиций спецификации: перерисовка целиком (редактируемые строки). */
function renderBomList(): void {
  bomList.innerHTML = drawingBomRows
    .map(
      (r, i) => `<div class="rowfield" data-brow="${i}">
        <input data-bi="${i}" data-bk="name" type="text" value="${bomEscape(r.name)}" placeholder="Наименование" aria-label="Наименование позиции ${i + 1}" style="min-width:100px">
        <input data-bi="${i}" data-bk="qty" type="number" min="1" step="1" value="${r.qty}" aria-label="Количество позиции ${i + 1}" style="width:40px">
        <input data-bi="${i}" data-bk="note" type="text" value="${bomEscape(r.note)}" placeholder="прим." aria-label="Примечание позиции ${i + 1}" style="width:52px">
        <button data-bdel="${i}" title="Удалить позицию" style="border:0;background:none;cursor:pointer;color:inherit">✕</button>
      </div>`
    )
    .join("");
}
el<HTMLInputElement>("#drawingBom").addEventListener("change", () => {
  drawingBomOn = el<HTMLInputElement>("#drawingBom").checked;
  bomEditor.hidden = !drawingBomOn;
  if (drawingBomOn && drawingBomRows.length === 0) {
    drawingBomRows = autoFillBomRows();
    renderBomList();
  }
  rebuildDrawingDoc();
});
bomList.addEventListener("input", e => {
  const t = e.target as HTMLInputElement | null;
  if (!t?.dataset.bk) return;
  const i = Number(t.dataset.bi);
  if (!Number.isInteger(i) || !drawingBomRows[i]) return;
  const key = t.dataset.bk;
  if (key === "qty") {
    const v = Number(t.value);
    drawingBomRows[i].qty = Number.isFinite(v) && v >= 1 ? Math.round(v) : 1;
  } else if (key === "name" || key === "note") {
    drawingBomRows[i][key] = t.value;
  }
  rebuildDrawingDoc();
});
bomList.addEventListener("click", e => {
  const t = e.target as HTMLElement | null;
  const del = t?.closest<HTMLElement>("[data-bdel]")?.dataset.bdel;
  if (del === undefined) return;
  drawingBomRows.splice(Number(del), 1);
  renderBomList();
  rebuildDrawingDoc();
});
el<HTMLButtonElement>("#bomAddRow").addEventListener("click", () => {
  drawingBomRows.push({ name: "Новая позиция", qty: 1, note: "" });
  renderBomList();
  rebuildDrawingDoc();
});
el<HTMLButtonElement>("#bomAutoFill").addEventListener("click", () => {
  drawingBomRows = autoFillBomRows();
  renderBomList();
  rebuildDrawingDoc();
  setStatus(`Спецификация заполнена по модели: ${drawingBomRows.length} поз.`, "ok");
});

// ── Технические требования (ГОСТ 2.316): тумблер, редактор пунктов ──
const techEditor = el<HTMLDivElement>("#techEditor");
const techList = el<HTMLDivElement>("#techList");
/** Список пунктов ТТ: перерисовка целиком (редактируемые строки). */
function renderTechList(): void {
  techList.innerHTML = drawingTechItems
    .map(
      (s, i) => `<div class="rowfield" data-trow="${i}">
        <input data-ti="${i}" type="text" value="${bomEscape(s)}" placeholder="Пункт ${i + 1}" aria-label="Пункт технических требований ${i + 1}" style="min-width:150px">
        <button data-tdel="${i}" title="Удалить пункт" style="border:0;background:none;cursor:pointer;color:inherit">✕</button>
      </div>`
    )
    .join("");
}
el<HTMLInputElement>("#drawingTech").addEventListener("change", () => {
  drawingTechOn = el<HTMLInputElement>("#drawingTech").checked;
  techEditor.hidden = !drawingTechOn;
  if (drawingTechOn && drawingTechItems.length === 0) {
    drawingTechItems = ["*Размеры для справок."];
    renderTechList();
  }
  rebuildDrawingDoc();
});
techList.addEventListener("input", e => {
  const t = e.target as HTMLInputElement | null;
  if (!t?.dataset.ti) return;
  const i = Number(t.dataset.ti);
  if (!Number.isInteger(i) || !drawingTechItems[i]) return;
  drawingTechItems[i] = t.value;
  rebuildDrawingDoc();
});
techList.addEventListener("click", e => {
  const t = e.target as HTMLElement | null;
  const del = t?.closest<HTMLElement>("[data-tdel]")?.dataset.tdel;
  if (del === undefined) return;
  drawingTechItems.splice(Number(del), 1);
  renderTechList();
  rebuildDrawingDoc();
});
el<HTMLButtonElement>("#techAddItem").addEventListener("click", () => {
  drawingTechItems.push("");
  renderTechList();
  rebuildDrawingDoc();
});

patternList.addEventListener("input", e => {
  const t = e.target as HTMLInputElement | HTMLSelectElement | null;
  if (!t?.dataset.pid || !t.dataset.pk) return;
  const key = t.dataset.pk;
  const node = graph.nodes.find(n => n.id === t.dataset.pid && n.kind === "pattern");
  if (!node) return;
  const cur = patternParamsOf(node);
  if (key === "source") {
    updatePatternParam(t.dataset.pid, "source", String(t.value));
    return;
  }
  if (key === "kind") {
    updatePatternParam(t.dataset.pid, "kind", t.value === "circular" ? "circular" : "linear");
    return;
  }
  if (key === "skip") {
    updatePatternParam(t.dataset.pid, "skip", String(t.value));
    return;
  }
  const v = Number(t.value);
  if (!Number.isFinite(v)) return;
  if (key === "count") {
    if (v < 2 || v > 200) return;
    updatePatternParam(t.dataset.pid, "count", Math.round(v));
    return;
  }
  if (key === "angleDeg" && v === 0) return;
  void cur;
  updatePatternParam(t.dataset.pid, key, v);
});
patternList.addEventListener("click", e => {
  const t = e.target as HTMLElement | null;
  const delId = t?.closest<HTMLElement>("[data-patdel]")?.dataset.patdel;
  if (delId) removePatternById(delId);
});

// --- Режим «Чертёж»: отрисовка листа A4 и экспорт DXF ---

function renderDrawingCanvas(): void {
  if (!drawingDoc) return;
  const dpr = window.devicePixelRatio;
  const rect = viewport.getBoundingClientRect();
  drawingCanvas.width = Math.max(1, Math.floor(rect.width * dpr));
  drawingCanvas.height = Math.max(1, Math.floor(rect.height * dpr));
  const ctx = drawingCanvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = rect.width;
  const H = rect.height;
  ctx.fillStyle = "#1b232e";
  ctx.fillRect(0, 0, W, H);
  const doc = drawingDoc;
  const k = Math.min((W - 40) / doc.sheetW, (H - 40) / doc.sheetH);
  const ox = (W - doc.sheetW * k) / 2;
  const oy = (H - doc.sheetH * k) / 2;
  ctx.fillStyle = "#f7f7f2";
  ctx.fillRect(ox, oy, doc.sheetW * k, doc.sheetH * k);
  ctx.strokeStyle = "#b9b9b0";
  ctx.lineWidth = 1;
  ctx.strokeRect(ox, oy, doc.sheetW * k, doc.sheetH * k);
  // Лист: y чертежа вверх, экранный y вниз.
  const P = (x: number, y: number): [number, number] => [ox + x * k, oy + (doc.sheetH - y) * k];
  const drawSegs = (segs: Seg2[], color: string, width: number, dash: number[] | null): void => {
    if (segs.length === 0) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash ?? []);
    ctx.beginPath();
    for (const seg of segs) {
      const [ax, ay] = P(seg.a[0], seg.a[1]);
      const [bx, by] = P(seg.b[0], seg.b[1]);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  };
  drawSegs(doc.frame, "#151515", 1.6, null);
  drawSegs(doc.title.lines, "#151515", 1.1, null);
  drawSegs(doc.roughnessMark?.lines ?? [], "#151515", 1.1, null);
  const viewIds: ViewId[] =
    doc.views.iso ? ["front", "top", "left", "iso" as ViewId] : ["front", "top", "left"];
  for (const v of viewIds) {
    drawSegs(doc.views[v].hidden, "#2e2e2e", 1.2, [6, 4]);
    drawSegs(doc.views[v].axes ?? [], "#151515", 1.0, [7, 2, 1.2, 2]);
    drawSegs(doc.views[v].visible, "#151515", 1.5, null);
  }
  if (doc.detail) {
    drawSegs(doc.detail.markerLines, "#151515", 1.0, null);
    drawSegs(doc.detail.view.hidden, "#2e2e2e", 1.2, [6, 4]);
    drawSegs(doc.detail.view.axes ?? [], "#151515", 1.0, [7, 2, 1.2, 2]);
    drawSegs(doc.detail.view.visible, "#151515", 1.5, null);
  }
  for (const tl of doc.threadLines ?? []) drawSegs(tl.segs, "#151515", 0.8, null);
  drawSegs(doc.bom?.lines ?? [], "#151515", 1.0, null);
  for (const d of doc.dims ?? []) drawSegs(d.lines, "#151515", 1.0, null);
  ctx.fillStyle = "#151515";
  const dimTexts = (doc.dims ?? []).map(d => d.text);
  for (const t of [...doc.title.texts, ...dimTexts, ...(doc.labels ?? []), ...(doc.bom?.texts ?? []), ...(doc.tech?.texts ?? []), ...(doc.roughnessMark?.texts ?? [])]) {
    if (!t.text) continue;
    ctx.font = `${t.size * k}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = t.align === "center" ? "center" : t.align === "right" ? "right" : "left";
    const [tx, ty] = P(t.x, t.y);
    if (t.rotated) {
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(t.text, tx, ty);
    }
  }
  ctx.textAlign = "left";
}

function exportDrawingDxf(): void {
  if (!drawingDoc) return;
  const num = (n: number) => (Math.round(n * 1000) / 1000).toString();
  const out: string[] = [
    "999",
    "MechCraft CAD — чертёж (мм, A4 297x210)",
    "0", "SECTION", "2", "HEADER",
    "9", "$ACADVER", "1", "AC1009",
    "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES"
  ];
  const line = (seg: Seg2, layer: string): void => {
    out.push(
      "0", "LINE", "8", layer,
      "10", num(seg.a[0]), "20", num(seg.a[1]),
      "11", num(seg.b[0]), "21", num(seg.b[1])
    );
  };
  for (const seg of drawingDoc.frame) line(seg, "FRAME");
  for (const seg of drawingDoc.title.lines) line(seg, "TITLE");
  for (const seg of drawingDoc.roughnessMark?.lines ?? []) line(seg, "ROUGHNESS");
  for (const tl of drawingDoc.threadLines ?? []) for (const seg of tl.segs) line(seg, "THREAD");
  for (const seg of drawingDoc.bom?.lines ?? []) line(seg, "BOM");
  for (const t of drawingDoc.bom?.texts ?? []) {
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "BOM",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text.replace("Ø", "%%c")
    );
  }
  for (const t of drawingDoc.tech?.texts ?? []) {
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "TECHREQ",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text.replace("Ø", "%%c")
    );
  }
  for (const v of drawingDoc.views.iso
    ? (["front", "top", "left", "iso"] as ViewId[])
    : (["front", "top", "left"] as ViewId[])) {
    for (const seg of drawingDoc.views[v].visible) line(seg, "VISIBLE");
    for (const seg of drawingDoc.views[v].hidden) line(seg, "HIDDEN");
    for (const seg of drawingDoc.views[v].axes ?? []) line(seg, "AXES");
  }
  if (drawingDoc.detail) {
    for (const seg of drawingDoc.detail.markerLines) line(seg, "VISIBLE");
    for (const seg of drawingDoc.detail.view.hidden) line(seg, "HIDDEN");
    for (const seg of drawingDoc.detail.view.axes ?? []) line(seg, "AXES");
    for (const seg of drawingDoc.detail.view.visible) line(seg, "VISIBLE");
  }
  for (const d of drawingDoc.dims ?? []) {
    for (const seg of d.lines) line(seg, "DIMENSION");
    const t = d.text;
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "DIMENSION",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text.replace("Ø", "%%c"),
      "50", t.rotated ? "90" : "0",
      "72", "1",
      "11", num(t.x), "21", num(t.y)
    );
  }
  for (const t of drawingDoc.title.texts) {
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "TITLE",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text
    );
  }
  for (const t of drawingDoc.roughnessMark?.texts ?? []) {
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "ROUGHNESS",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text
    );
  }
  for (const t of drawingDoc.labels ?? []) {
    if (!t.text) continue;
    out.push(
      "0", "TEXT", "8", "SECTION",
      "10", num(t.x), "20", num(t.y),
      "40", num(t.size), "1", t.text
    );
  }
  out.push("0", "ENDSEC", "0", "EOF");
  download(new Blob([out.join("\r\n") + "\r\n"], { type: "application/dxf" }), "mechcraft-drawing.dxf");
  setStatus(`Чертёж экспортирован в DXF: слои VISIBLE/HIDDEN/FRAME/TITLE, масштаб ${drawingDoc.scaleLabel}.`, "ok");
}

function exportDrawingPdf(): void {
  if (!drawingDoc) return;
  const bytes = drawingToPdf(drawingDoc);
  download(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), "mechcraft-drawing.pdf");
  setStatus(`Чертёж экспортирован в PDF: A4 ${drawingDoc.sheetW}×${drawingDoc.sheetH} мм, масштаб ${drawingDoc.scaleLabel}, кириллица транслитерацией.`, "ok");
}

// --- Экспорт эскиза в DXF (R12, геометрия в мм) ---

function exportDxf(): void {
  const pts = sketch?.points ?? [];
  const lines = sketch?.lines ?? [];
  const circles = sketch?.circles ?? [];
  const arcs = sketch?.arcs ?? [];
  const splines = sketch?.splines ?? [];
  const ses = sketch?.superellipses ?? [];
  if (lines.length === 0 && circles.length === 0 && arcs.length === 0 && splines.length === 0 && ses.length === 0) {
    setStatus("Нечего экспортировать: активный эскиз пуст.", "error");
    return;
  }
  const num = (n: number) => (Math.round(n * 1000) / 1000).toString();
  const out: string[] = [
    "999",
    "MechCraft CAD — экспорт эскиза (мм)",
    "0", "SECTION", "2", "HEADER",
    "9", "$ACADVER", "1", "AC1009",
    "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
  ];
  for (const l of lines) {
    const a = pts.find(p => p.id === l.a);
    const b = pts.find(p => p.id === l.b);
    if (!a || !b) continue;
    out.push(
      "0", "LINE", "8", "SKETCH",
      "10", num(a.x), "20", num(a.y),
      "11", num(b.x), "21", num(b.y)
    );
  }
  for (const c of circles) {
    const center = pts.find(p => p.id === c.center);
    if (!center) continue;
    out.push(
      "0", "CIRCLE", "8", "SKETCH",
      "10", num(center.x), "20", num(center.y),
      "40", num(c.r)
    );
  }
  for (const arc of arcs) {
    const pa = pts.find(p => p.id === arc.a);
    const pm = pts.find(p => p.id === arc.m);
    const pb = pts.find(p => p.id === arc.b);
    if (!pa || !pm || !pb) continue;
    const circ = circumCircle([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y]);
    if (!circ || !(circ.r > 0)) continue;
    // DXF ARC всегда CCW от 50 до 51: выбираем направление по середине.
    const a0 = Math.atan2(pa.y - circ.cy, pa.x - circ.cx);
    const a1 = Math.atan2(pb.y - circ.cy, pb.x - circ.cx);
    const am = Math.atan2(pm.y - circ.cy, pm.x - circ.cx);
    const angles = dxfArcAngles(a0, am, a1);
    const startDeg = (angles.start * 180) / Math.PI;
    const endDeg = (angles.end * 180) / Math.PI;
    out.push(
      "0", "ARC", "8", "SKETCH",
      "10", num(circ.cx), "20", num(circ.cy),
      "40", num(circ.r),
      "50", num(startDeg), "51", num(endDeg)
    );
  }
  for (const spline of splines) {
    const coords: Array<{ x: number; y: number }> = [];
    for (const pid of spline.points) {
      const p = pts.find(q => q.id === pid);
      if (!p) {
        coords.length = 0;
        break;
      }
      coords.push({ x: p.x, y: p.y });
    }
    if (coords.length < 3) continue;
    if (spline.mode === "control") {
      // B-сплайн: контрольные точки (10/20/30) + clamped узловой вектор (40).
      // Наш импорт и современные CAD читают это как точную кривую de Boor.
      if (coords.length < 4) continue;
      const wrapped = spline.closed ? [...coords, coords[0], coords[1], coords[2]] : coords;
      const knots = spline.closed
        ? Array.from({ length: wrapped.length + 4 }, (_, i) => i)
        : clampedKnots(wrapped.length, 3);
      out.push(
        "0", "SPLINE", "8", "SKETCH",
        "70", String(spline.closed ? 9 : 8),
        "71", "3"
      );
      for (const kv of knots) out.push("40", num(kv));
      for (const c of wrapped) out.push("10", num(c.x), "20", num(c.y), "30", "0.0");
      continue;
    }
    // SPLINE с fit-точками (11/21): современные CAD и наш импорт читают их
    // как сглаженную кривую через опорные точки. Флаги: планарная (+замкнутая).
    const flags = spline.closed ? 9 : 8;
    out.push(
      "0", "SPLINE", "8", "SKETCH",
      "70", String(flags),
      "71", "3", "72", "0", "73", "0", "74", String(coords.length)
    );
    for (const c of coords) {
      out.push("11", num(c.x), "21", num(c.y), "31", "0.0");
    }
  }
  // Суперэллипсы: замкнутая LWPOLYLINE по полярной аппроксимации — наш
  // импорт читает вершины, современные CAD сохраняют форму без сглаживания.
  for (const se of ses) {
    const center = pts.find(p => p.id === se.center);
    if (!center || !(se.a > 0) || !(se.b > 0) || !(se.n > 0)) continue;
    const poly = superellipsePolyline(center.x, center.y, se.a, se.b, se.n);
    if (!poly) continue;
    const ring = poly.slice(0, -1); // последняя точка дублирует первую
    out.push("0", "LWPOLYLINE", "8", "SKETCH", "90", String(ring.length), "70", "1");
    for (const v of ring) out.push("10", num(v[0]), "20", num(v[1]));
  }
  out.push("0", "ENDSEC", "0", "EOF");
  const blob = new Blob([out.join("\r\n") + "\r\n"], { type: "application/dxf" });
  download(blob, "mechcraft-sketch.dxf");
  setStatus(
    `DXF экспортирован: ${lines.length} линий, ${circles.length} окружностей, ${arcs.length} дуг, ${splines.length} сплайнов, ${ses.length} суперэллипсов.`,
    "ok"
  );
}

function pluralRu(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function applyDxfImport(res: DxfParseResult): void {
  // Создаём результат отдельно: неудачный импорт не меняет текущий эскиз.
  const staged = createSketch();
  const index = new DxfPointIndex();
  const pid = (x: number, y: number): string => index.getOrCreate(x, y, () => {
    const id = nextId("p");
    staged.points.push({ id, x, y });
    return id;
  });
  let addedLines = 0;
  for (const l of res.lines) {
    const a = pid(l.x1, l.y1);
    const b = pid(l.x2, l.y2);
    if (a === b) continue;
    staged.lines.push({ id: nextId("l"), a, b });
    addedLines++;
  }
  let addedCircles = 0;
  for (const c of res.circles) {
    if (!(c.r > 0)) continue;
    staged.circles.push({ id: nextId("c"), center: pid(c.cx, c.cy), r: c.r });
    addedCircles++;
  }
  let addedArcs = 0;
  for (const a of res.arcs) {
    if (!(a.r > 0)) continue;
    const pt = (ang: number) => ({ x: a.cx + a.r * Math.cos(ang), y: a.cy + a.r * Math.sin(ang) });
    const ps = pt(a.start);
    const pe = pt(a.start + a.sweep);
    const pmid = pt(a.start + a.sweep / 2);
    const idA = pid(ps.x, ps.y);
    const idB = pid(pe.x, pe.y);
    const idM = pid(pmid.x, pmid.y);
    if (idA === idB || idA === idM || idB === idM) continue;
    staged.arcs.push({ id: nextId("ar"), a: idA, m: idM, b: idB });
    addedArcs++;
  }
  let addedSplines = 0;
  for (const sp of res.splines) {
    if (sp.points.length < 3) continue;
    const ids = sp.points.map(p => pid(p.x, p.y));
    // Три совпавшие вершины с допуском 0.001 мм — вырожденный сплайн.
    if (new Set(ids).size < 3) continue;
    if (!staged.splines) staged.splines = [];
    staged.splines.push({
      id: nextId("sp"),
      points: ids,
      closed: sp.closed || undefined
    });
    addedSplines++;
  }
  const summarize = (values: string[]): string => {
    const unique = [...new Set(values)];
    return unique.slice(0, 5).join(", ") + (unique.length > 5 ? ` и ещё ${unique.length - 5} типов` : "");
  };
  const skipNote = res.skipped.length > 0 ? `; пропущено (${res.skipped.length}): ${summarize(res.skipped)}` : "";
  const warningNote = res.warnings.length > 0 ? `; внимание: ${summarize(res.warnings)}` : "";
  if (addedLines === 0 && addedCircles === 0 && addedArcs === 0 && addedSplines === 0) {
    setStatus(`DXF: подходящих сущностей нет${skipNote}.`, "error");
    return;
  }
  // Вырожденные линии/дуги/сплайны не должны оставлять осиротевшие точки.
  const used = new Set<string>();
  for (const l of staged.lines) { used.add(l.a); used.add(l.b); }
  for (const c of staged.circles) used.add(c.center);
  for (const a of staged.arcs) { used.add(a.a); used.add(a.m); used.add(a.b); }
  for (const sp of staged.splines ?? []) for (const id of sp.points) used.add(id);
  for (const p of staged.points) if (used.has(p.id)) sketch.points.push(p);
  for (const l of staged.lines) sketch.lines.push(l);
  for (const c of staged.circles) sketch.circles.push(c);
  for (const a of staged.arcs) sketch.arcs.push(a);
  if (staged.splines?.length) {
    if (!sketch.splines) sketch.splines = [];
    for (const sp of staged.splines) sketch.splines.push(sp);
  }
  const unitNote = res.units ? `; единицы: ${res.units} → мм` : "; единицы не указаны — приняты мм";
  rebuild();
  // Импорт не должен скрывать ошибку пересборки или предупреждение о частичном теле.
  const rebuildMessage = statusEl.textContent ?? "";
  const rebuildError = statusEl.classList.contains("error");
  const rebuildNote = rebuildError || !currentMeshData || rebuildMessage.includes("⚠")
    ? `; построение: ${rebuildMessage}` : "";
  setStatus(
    `Импорт DXF: ${addedLines} ${pluralRu(addedLines, "линия", "линии", "линий")}, ` +
      `${addedCircles} ${pluralRu(addedCircles, "окружность", "окружности", "окружностей")}, ` +
      `${addedArcs} ${pluralRu(addedArcs, "дуга", "дуги", "дуг")}, ` +
      `${addedSplines} ${pluralRu(addedSplines, "сплайн", "сплайна", "сплайнов")}` +
      `${unitNote}${skipNote}${warningNote}${rebuildNote}.`,
    rebuildError ? "error" : "ok"
  );
}

function saveProject(): void {
  const json = serializeProject(currentProject());
  download(new Blob([json], { type: "application/json" }), "mechcraft-project.mcad.json");
  setStatus("Проект сохранён (схема v2: эскиз + ограничения + размеры).", "ok");
}

el<HTMLButtonElement>("#new").addEventListener("click", newProject);
el<HTMLButtonElement>("#save").addEventListener("click", saveProject);
el<HTMLButtonElement>("#exportDxf").addEventListener("click", exportDxf);
el<HTMLButtonElement>("#modeDrawing").addEventListener("click", () => setMode("drawing"));
el<HTMLButtonElement>("#drawingDxf").addEventListener("click", exportDrawingDxf);
el<HTMLSelectElement>("#drawingBase").addEventListener("change", () => {
  if (mode !== "drawing") return;
  drawingBaseView = el<HTMLSelectElement>("#drawingBase").value as BaseViewId;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
});

el<HTMLInputElement>("#drawingIso").addEventListener("change", () => {
  if (mode !== "drawing") return;
  drawingIsoEnabled = el<HTMLInputElement>("#drawingIso").checked;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
});

el<HTMLSelectElement>("#drawingScale").addEventListener("change", () => {
  if (mode !== "drawing") return;
  const raw = el<HTMLSelectElement>("#drawingScale").value;
  drawingScaleOverride = raw === "auto" ? null : Number(raw);
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
});

el<HTMLSelectElement>("#drawingRa").addEventListener("change", () => {
  if (mode !== "drawing") return;
  const raw = el<HTMLSelectElement>("#drawingRa").value;
  drawingRa = raw;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
});

el<HTMLInputElement>("#drawingSection").addEventListener("change", () => {
  if (mode !== "drawing") return;
  drawingSectionOn = el<HTMLInputElement>("#drawingSection").checked;
  if (!drawingSectionOn) drawingSectionAt = null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLSelectElement>("#drawingSectionMode").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn) return;
  const mv = el<HTMLSelectElement>("#drawingSectionMode").value;
  drawingSectionMode = mv === "half" ? "half" : mv === "stepped" ? "stepped" : mv === "local" ? "local" : "full";
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionY2").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn || drawingSectionMode !== "stepped") return;
  const v = Number(el<HTMLInputElement>("#drawingSectionY2").value);
  drawingSectionY2 = Number.isFinite(v) ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionXBend").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn || drawingSectionMode !== "stepped") return;
  const v = Number(el<HTMLInputElement>("#drawingSectionXBend").value);
  drawingSectionXBend = Number.isFinite(v) ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionLocalX").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn || drawingSectionMode !== "local") return;
  const v = Number(el<HTMLInputElement>("#drawingSectionLocalX").value);
  drawingSectionLocalX = Number.isFinite(v) ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionLocalY").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn || drawingSectionMode !== "local") return;
  const v = Number(el<HTMLInputElement>("#drawingSectionLocalY").value);
  drawingSectionLocalY = Number.isFinite(v) ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionLocalR").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn || drawingSectionMode !== "local") return;
  const v = Number(el<HTMLInputElement>("#drawingSectionLocalR").value);
  drawingSectionLocalR = Number.isFinite(v) && v >= 0.5 ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingDetail").addEventListener("change", () => {
  if (mode !== "drawing") return;
  drawingDetailOn = el<HTMLInputElement>("#drawingDetail").checked;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLSelectElement>("#drawingDetailAnchor").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingDetailOn) return;
  drawingDetailAnchor = Number(el<HTMLSelectElement>("#drawingDetailAnchor").value) || 0;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingDetailR").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingDetailOn) return;
  const v = Number(el<HTMLInputElement>("#drawingDetailR").value);
  if (Number.isFinite(v) && v >= 3 && v <= 60) drawingDetailR = v;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLSelectElement>("#drawingDetailMult").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingDetailOn) return;
  const v = Number(el<HTMLSelectElement>("#drawingDetailMult").value);
  drawingDetailMult = v === 4 ? 4 : 2;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLInputElement>("#drawingSectionY").addEventListener("change", () => {
  if (mode !== "drawing" || !drawingSectionOn) return;
  const v = Number(el<HTMLInputElement>("#drawingSectionY").value);
  drawingSectionAt = Number.isFinite(v) ? v : null;
  if (!currentMeshData || modelExportBlock) return;
  rebuildDrawingDoc();
  updateActionButtons();
});

el<HTMLButtonElement>("#drawingPdf").addEventListener("click", exportDrawingPdf);
el<HTMLButtonElement>("#importDxf").addEventListener("click", () => dxfInput.click());
dxfInput.addEventListener("change", async () => {
  const file = dxfInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    applyDxfImport(parseDxf(text));
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка чтения DXF", "error");
  }
  dxfInput.value = "";
});
el<HTMLButtonElement>("#importStep").addEventListener("click", () => stepInput.click());
el<HTMLButtonElement>("#importIges").addEventListener("click", () => igesInput.click());

/** Импорт STEP/IGES: валидация до записи, узел в графе, пересборка. */
async function handleShapeImport(input: HTMLInputElement, format: "step" | "iges"): Promise<void> {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    kernel.importShapeText(text, format); // валидация до записи в граф
    shapeImportCache = null;
    const existing = graph.nodes.find(n => n.kind === "import");
    if (existing) {
      graph = updateParameters(graph, existing.id, { format, source: text });
      if (graph.nodes.find(n => n.id === existing.id)?.suppressed) {
        graph = suppressFeature(graph, existing.id, false);
      }
    } else {
      graph = addFeature(graph, {
        id: "import-1",
        kind: "import",
        label: `Импорт ${format.toUpperCase()}`,
        parameters: { format, source: text },
        dependsOn: [],
        suppressed: false,
      });
    }
    setMode("model");
    rebuild();
    if (currentMeshData) fitModelView();
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка чтения файла", "error");
  }
  input.value = "";
}

stepInput.addEventListener("change", () => void handleShapeImport(stepInput, "step"));
igesInput.addEventListener("change", () => void handleShapeImport(igesInput, "iges"));

el<HTMLButtonElement>("#undo").addEventListener("click", undo);
el<HTMLButtonElement>("#redo").addEventListener("click", redo);
el<HTMLButtonElement>("#open").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = parseProject(text);
    applyProject(parsed.doc, parsed.migratedFrom);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка открытия файла", "error");
  }
  fileInput.value = "";
});
function mayExportModel(): boolean {
  if (!currentMeshData) {
    setStatus("Нет корректно построенного тела для 3D-экспорта.", "error");
    return false;
  }
  if (modelExportBlock) {
    setStatus(modelExportBlock, "error");
    return false;
  }
  return true;
}

el<HTMLButtonElement>("#stl").addEventListener("click", () => {
  if (!mayExportModel()) return;
  if (!currentMeshData) {
    setStatus("Нет тела для экспорта — сначала постройте модель.", "error");
    return;
  }
  const stl = kernel.exportSTL(currentMeshData, "mechcraft-model");
  download(new Blob([stl], { type: "model/stl" }), "mechcraft-model.stl");
  setStatus("STL экспортирован.", "ok");
});

el<HTMLButtonElement>("#exportStep").addEventListener("click", () => {
  if (!mayExportModel()) return;
  try {
    const importNode = graph.nodes.find(n => n.kind === "import");
    if (importNode && !importNode.suppressed) {
      const fmt = String(importNode.parameters.format) === "iges" ? "iges" : "step";
      const src = String(importNode.parameters.source ?? "");
      const step = kernel.exportImported(src, fmt, "step");
      download(new Blob([step], { type: "application/step" }), "mechcraft-part.step");
      const kb = Math.max(1, Math.round(step.length / 1024));
      setStatus(`STEP экспортирован (из импорта): ${kb} КБ.`, "ok");
      return;
    }
    const { loops } = extractProfileLoops(sketchBase);
    if (loops.length === 0) {
      setStatus("Нет контура для STEP-экспорта.", "error");
      return;
    }
    if (currentOp() === "loft") {
      if (!sketchCut) {
        throw new Error("Для экспорта лофта нужен верхний профиль — нарисуйте контур в Эскизе 2");
      }
      const { loops: loftTop } = extractProfileLoops(sketchCut);
      if (loftTop.length === 0) {
        throw new Error("Верхний профиль лофта пуст — нарисуйте замкнутый контур в Эскизе 2");
      }
      const step = kernel.exportStep([], [], extrudeDepth(), {
        loft: {
          bottom: loops[0],
          top: loftTop[0],
          sections: activeSections()
            .filter(x => !x.node.suppressed)
            .map(x => {
              const { loops: secL } = extractProfileLoops(x.e.sketch);
              if (secL.length === 0) {
                throw new Error(`Сечение «${x.node.label}» пусто — экспорт невозможен`);
              }
              return { loop: secL[0], z: sectionZOf(x.node.id) };
            }),
          ...(currentLoftGuides().length > 0 ? { guides: currentLoftGuides() } : {})
        }
      });
      download(new Blob([step], { type: "application/step" }), "mechcraft-loft.step");
      const kb = Math.max(1, Math.round(step.length / 1024));
      setStatus(`STEP лофт экспортирован (OCCT ThruSections): ${kb} КБ.`, "ok");
      return;
    }
    const { specs: cutSpecs, loops: cutLoops } =
      currentOp() === "revolve" ? revolveCutArgs() : currentCuts();
    const baseLoops = currentOp() === "revolve" ? [...loops, ...throughHoleLoops()] : loops;
    const step = kernel.exportStep(baseLoops, cutLoops, extrudeDepth(), {
      fillet: filletParam(),
      chamfer: chamferParam(),
      ...(currentOp() === "revolve" ? { revolve: revolveParam() } : {}),
      ...(cutSpecs.length > 0 ? { cuts: cutSpecs } : {}),
      ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
      ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
    });
    download(new Blob([step], { type: "application/step" }), "mechcraft-part.step");
    const kb = Math.max(1, Math.round(step.length / 1024));
    setStatus(`STEP экспортирован: ${kb} КБ.`, "ok");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка STEP-экспорта", "error");
  }
});

el<HTMLButtonElement>("#exportStl").addEventListener("click", () => {
  if (!mayExportModel()) return;
  try {
    const importNode = graph.nodes.find(n => n.kind === "import");
    if (importNode && !importNode.suppressed) {
      const fmt = String(importNode.parameters.format) === "iges" ? "iges" : "step";
      const src = String(importNode.parameters.source ?? "");
      const ascii = stlAsciiInput.checked;
      const bytes = kernel.exportImportedStl(src, fmt, ascii);
      download(new Blob([bytes.buffer as ArrayBuffer], { type: "model/stl" }), "mechcraft-part.stl");
      const kb = Math.max(1, Math.round(bytes.length / 1024));
      const tri = ascii
        ? (new TextDecoder().decode(bytes).match(/facet normal/g) ?? []).length
        : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
      setStatus(`STL (${ascii ? "ASCII" : "бинарный"}) экспортирован (из импорта): ${kb} КБ, треугольников: ${tri}.`, "ok");
      return;
    }
    const { loops } = extractProfileLoops(sketchBase);
    if (loops.length === 0) {
      setStatus("Нет контура для STL-экспорта.", "error");
      return;
    }
    if (currentOp() === "loft") {
      if (!sketchCut) {
        throw new Error("Для экспорта лофта нужен верхний профиль — нарисуйте контур в Эскизе 2");
      }
      const { loops: loftTop } = extractProfileLoops(sketchCut);
      if (loftTop.length === 0) {
        throw new Error("Верхний профиль лофта пуст — нарисуйте замкнутый контур в Эскизе 2");
      }
      const ascii = stlAsciiInput.checked;
      const bytes = kernel.exportStl([], [], extrudeDepth(), {
        stlAscii: ascii,
        loft: {
          bottom: loops[0],
          top: loftTop[0],
          sections: activeSections()
            .filter(x => !x.node.suppressed)
            .map(x => {
              const { loops: secL } = extractProfileLoops(x.e.sketch);
              if (secL.length === 0) {
                throw new Error(`Сечение «${x.node.label}» пусто — экспорт невозможен`);
              }
              return { loop: secL[0], z: sectionZOf(x.node.id) };
            }),
          ...(currentLoftGuides().length > 0 ? { guides: currentLoftGuides() } : {})
        }
      });
      download(new Blob([bytes.buffer as ArrayBuffer], { type: "model/stl" }), "mechcraft-loft.stl");
      const tri = ascii
        ? (new TextDecoder().decode(bytes).match(/facet normal/g) ?? []).length
        : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
      setStatus(`STL (${ascii ? "ASCII" : "бинарный"}) лофт экспортирован (тесселяция OCCT): ${Math.max(1, Math.round(bytes.length / 1024))} КБ, треугольников: ${tri}.`, "ok");
      return;
    }
    const { specs: cutSpecs, loops: cutLoops } =
      currentOp() === "revolve" ? revolveCutArgs() : currentCuts();
    const baseLoops = currentOp() === "revolve" ? [...loops, ...throughHoleLoops()] : loops;
    const ascii = stlAsciiInput.checked;
    const bytes = kernel.exportStl(baseLoops, cutLoops, extrudeDepth(), {
      stlAscii: ascii,
      fillet: filletParam(),
      chamfer: chamferParam(),
      ...(currentOp() === "revolve" ? { revolve: revolveParam() } : {}),
      ...(cutSpecs.length > 0 ? { cuts: cutSpecs } : {}),
      ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
      ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
    });
    download(new Blob([bytes.buffer as ArrayBuffer], { type: "model/stl" }), "mechcraft-part.stl");
    const tri = ascii
      ? (new TextDecoder().decode(bytes).match(/facet normal/g) ?? []).length
      : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    setStatus(`STL (${ascii ? "ASCII" : "бинарный"}) экспортирован: ${Math.max(1, Math.round(bytes.length / 1024))} КБ, треугольников: ${tri}.`, "ok");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка STL-экспорта", "error");
  }
});

el<HTMLButtonElement>("#exportIges").addEventListener("click", () => {
  if (!mayExportModel()) return;
  try {
    const importNode = graph.nodes.find(n => n.kind === "import");
    if (importNode && !importNode.suppressed) {
      const fmt = String(importNode.parameters.format) === "iges" ? "iges" : "step";
      const src = String(importNode.parameters.source ?? "");
      const iges = kernel.exportImported(src, fmt, "iges");
      download(new Blob([iges], { type: "application/iges" }), "mechcraft-part.iges");
      const kb = Math.max(1, Math.round(iges.length / 1024));
      setStatus(`IGES экспортирован (из импорта): ${kb} КБ.`, "ok");
      return;
    }
    const { loops } = extractProfileLoops(sketchBase);
    if (loops.length === 0) {
      setStatus("Нет контура для IGES-экспорта.", "error");
      return;
    }
    if (currentOp() === "loft") {
      if (!sketchCut) {
        throw new Error("Для экспорта лофта нужен верхний профиль — нарисуйте контур в Эскизе 2");
      }
      const { loops: loftTop } = extractProfileLoops(sketchCut);
      if (loftTop.length === 0) {
        throw new Error("Верхний профиль лофта пуст — нарисуйте замкнутый контур в Эскизе 2");
      }
      const iges = kernel.exportIges([], [], extrudeDepth(), {
        loft: {
          bottom: loops[0],
          top: loftTop[0],
          sections: activeSections()
            .filter(x => !x.node.suppressed)
            .map(x => {
              const { loops: secL } = extractProfileLoops(x.e.sketch);
              if (secL.length === 0) {
                throw new Error(`Сечение «${x.node.label}» пусто — экспорт невозможен`);
              }
              return { loop: secL[0], z: sectionZOf(x.node.id) };
            }),
          ...(currentLoftGuides().length > 0 ? { guides: currentLoftGuides() } : {})
        }
      });
      download(new Blob([iges], { type: "application/iges" }), "mechcraft-loft.iges");
      const kb = Math.max(1, Math.round(iges.length / 1024));
      setStatus(`IGES лофт экспортирован (OCCT ThruSections): ${kb} КБ.`, "ok");
      return;
    }
    const { specs: cutSpecs, loops: cutLoops } =
      currentOp() === "revolve" ? revolveCutArgs() : currentCuts();
    const baseLoops = currentOp() === "revolve" ? [...loops, ...throughHoleLoops()] : loops;
    const iges = kernel.exportIges(baseLoops, cutLoops, extrudeDepth(), {
      fillet: filletParam(),
      chamfer: chamferParam(),
      ...(currentOp() === "revolve" ? { revolve: revolveParam() } : {}),
      ...(cutSpecs.length > 0 ? { cuts: cutSpecs } : {}),
      ...(filletEdgesParam().length > 0 ? { filletEdges: filletEdgesParam() } : {}),
      ...(filletEdgeRadiiParam().length > 0 ? { filletEdgeRadii: filletEdgeRadiiParam() } : {})
    });
    download(new Blob([iges], { type: "application/iges" }), "mechcraft-part.iges");
    const kb = Math.max(1, Math.round(iges.length / 1024));
    setStatus(`IGES экспортирован: ${kb} КБ.`, "ok");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Ошибка IGES-экспорта", "error");
  }
});

// ---------------------------------------------------------------------------
// Демо-проект: плита 60×40×12 с отверстием Ø12
// ---------------------------------------------------------------------------

function seedDemo(): void {
  sketchBase = createSketch();
  sketchCut = null;
  sketchSections = [];
  editingSectionIdx = null;
  editingCut = false;
  sketch = sketchBase;
  const p0 = { id: "p0", x: 0, y: 0, fixed: true };
  const p1 = { id: "p1", x: 60, y: 0 };
  const p2 = { id: "p2", x: 60, y: 40 };
  const p3 = { id: "p3", x: 0, y: 40 };
  const pc = { id: "pc", x: 30, y: 20, fixed: true };
  sketch.points.push(p0, p1, p2, p3, pc);
  sketch.lines.push(
    { id: "l0", a: "p0", b: "p1" },
    { id: "l1", a: "p1", b: "p2" },
    { id: "l2", a: "p2", b: "p3" },
    { id: "l3", a: "p3", b: "p0" }
  );
  sketch.circles.push({ id: "c0", center: "pc", r: 6 });
  sketch.constraints.push(
    { id: "k-h0", type: "horizontal", targets: ["l0"] },
    { id: "k-v1", type: "vertical", targets: ["l1"] },
    { id: "k-h2", type: "horizontal", targets: ["l2"] },
    { id: "k-v3", type: "vertical", targets: ["l3"] },
    { id: "k-dw", type: "distance", targets: ["p0", "p1"], value: 60 },
    { id: "k-dh", type: "distance", targets: ["p1", "p2"], value: 40 },
    { id: "k-dr", type: "radius", targets: ["c0"], value: 6 }
  );
  graph = baseGraph();
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

for (const [key, info] of Object.entries(MATERIALS)) {
  const option = document.createElement("option");
  option.value = key;
  option.textContent = `${info.name} (${info.density} г/см³)`;
  materialSelect.append(option);
}
materialSelect.value = material;
materialSelect.addEventListener("change", () => {
  material = materialSelect.value;
  rebuild();
});

await initOcct();
document.body.dataset.occt = occtReady() ? "on" : "off";
(window as unknown as Record<string, unknown>).__occtModule = occtModule;
seedDemo();
syncDepthInput();
hintEl.textContent = modeHint("model");
kernelInfoEl.textContent = kernel.status().message;
controls.enableRotate = true;
renderAll();
rebuild();
fitModelView();
setStatus("Демо-деталь: плита 60×40×12 с отверстием Ø12. Измените размер справа — тело пересоберётся.", "ok");

function animate(): void {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();
