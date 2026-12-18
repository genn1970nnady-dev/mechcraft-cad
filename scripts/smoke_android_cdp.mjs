import { execFileSync } from "node:child_process";
// Только для debug APK и CI: чтение DOM через DevTools, без изменения приложения.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let target;
for (let i = 0; i < 45; i++) {
  try {
    const pages = await (await fetch('http://127.0.0.1:9224/json')).json();
    target = pages.find(p => p.webSocketDebuggerUrl && p.url.includes('appassets.androidplatform.net'));
    if (target) break;
  } catch { /* WebView ещё запускается */ }
  await pause(2000);
}
if (!target) throw new Error('WebView DevTools не обнаружил локальную страницу');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
const requests = new Map();
ws.onmessage = event => {
  const data = JSON.parse(event.data);
  if (data.id && requests.has(data.id)) { requests.get(data.id)(data); requests.delete(data.id); }
};
function evaluate(expression) {
  return new Promise(resolve => { const next = ++id; requests.set(next, resolve); ws.send(JSON.stringify({id: next, method: 'Runtime.evaluate', params: { expression, returnByValue: true, userGesture: true }})); });
}
let state;
for (let i = 0; i < 45; i++) {
  const result = await evaluate("JSON.stringify({title:document.title,status:document.querySelector('#status')?.textContent,readout:document.querySelector('#readout')?.textContent,body:document.body?.innerText?.slice(0,300)})");
  try { state = JSON.parse(result.result.result.value); } catch { state = null; }
  if (state?.readout?.includes('27445')) break;
  await pause(2000);
}
if (!state?.readout?.includes('27445')) throw new Error('Демо-модель не загрузилась: ' + JSON.stringify(state));
const trigger = await evaluate("(() => {const f=document.querySelector('#fillet');if(!f || f.closest('[hidden]')) return false;f.value='2';f.dispatchEvent(new Event('input',{bubbles:true}));f.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
if (!trigger.result.result.value) throw new Error('OCCT не инициализировался: поле скругления недоступно');
let fillet;
for (let i = 0; i < 45; i++) {
  const result = await evaluate("JSON.stringify({status:document.querySelector('#status')?.textContent,readout:document.querySelector('#readout')?.textContent})");
  try { fillet = JSON.parse(result.result.result.value); } catch { fillet = null; }
  if (fillet?.status?.includes('скругление r2')) break;
  await pause(2000);
}
if (!fillet?.status?.includes('скругление r2')) throw new Error('OCCT скругление не выполнилось: ' + JSON.stringify(fillet));
const volume = Number(fillet.readout.match(/Объём:\s*([\d.]+)/)?.[1]);
if (!(volume > 0 && volume < 27445)) throw new Error('Неверный объём после скругления: ' + volume);
const panelsResult = await evaluate(`(() => {
  const nav = document.querySelector('#mobileProperties');
  if (!nav || getComputedStyle(nav).display === 'none') return 'no navigation';
  for (const button of document.querySelectorAll('.mobile-tabs button')) { const r=button.getBoundingClientRect(); if (r.left < 0 || r.right > innerWidth + 1 || r.width < 40) return 'navigation clipped'; }
  nav.click();
  const right = document.querySelector('.panel.right');
  if (getComputedStyle(right).display === 'none' || right.getBoundingClientRect().width < 100) return 'properties hidden';
  document.querySelector('#mobileTools').click();
  if (getComputedStyle(document.querySelector('.panel.left')).display === 'none' || getComputedStyle(right).display !== 'none') return 'tools hidden';
  document.querySelector('#mobileView').click();
  if (getComputedStyle(document.querySelector('.panel.left')).display !== 'none') return 'panel did not close';
  return 'ok';
})()`);
if (panelsResult.result.result.value !== 'ok') throw new Error('Мобильные панели: ' + panelsResult.result.result.value);

// Настоящий Android Storage Access Framework: создать файл и открыть его обратно.
const adb = (...args) => execFileSync('adb', args, {encoding: 'utf8', timeout: 30000}).trim();
async function screen() {
  // UiAutomator иногда возвращает успех без XML, пока окно перестраивается.
  // Повторяем только получение свежего снимка: старый файл удалён перед каждой
  // попыткой, а кнопки и содержимое по-прежнему проверяются отдельно.
  let detail = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    adb('shell', 'rm', '-f', '/sdcard/mc-ui.xml');
    let output = '';
    try { output = adb('shell', 'uiautomator', 'dump', '/sdcard/mc-ui.xml'); }
    catch (error) {
      if (error.status !== 137 || !String(error.stdout).includes('UI hierchary dumped to:')) throw error;
      output = String(error.stdout);
    }
    try {
      const xml = adb('shell', 'cat', '/sdcard/mc-ui.xml');
      if (xml.includes('<hierarchy') && xml.includes('</hierarchy>')) return xml;
      detail = 'некорректный XML';
    } catch (error) {
      detail = `нет файла UI dump; uiautomator: ${output.slice(0, 500)}`;
    }
    await pause(1500);
  }
  throw new Error(`Не удалось получить свежий UI dump после 4 попыток: ${detail}`);
}
function findButton(xml, test) {
  for (const node of xml.match(/<node\b[^>]*>/g) ?? []) {
    if (!test(node)) continue;
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (bounds) return [Math.floor((+bounds[1] + +bounds[3]) / 2), Math.floor((+bounds[2] + +bounds[4]) / 2)];
  }
  return null;
}
async function clickNative(test, description) {
  let xml = '';
  for (let i = 0; i < 15; i++) {
    await pause(1500);
    xml = await screen();
    const point = findButton(xml, test);
    if (point) { adb('shell', 'input', 'tap', String(point[0]), String(point[1])); return; }
  }
  throw new Error('Android диалог: не найдено ' + description + ': ' + xml.slice(0, 12000));
}
async function waitStatus(expected) {
  for (let i = 0; i < 30; i++) {
    const result = await evaluate("document.querySelector('#status').textContent");
    if (result.result.result.value.includes(expected)) return;
    await pause(500);
  }
  throw new Error('Не получен статус: ' + expected);
}
await evaluate("document.querySelector('#save').click()");
let cancelDialog = false;
// Эмулятор под нагрузкой (CI) может открывать системный диалог дольше 15с:
// ждём 30с и каждые 10с повторяем тап — первый мог быть проглочен при загрузке.
for (let i = 0; i < 30; i++) {
  await pause(1000);
  if (i > 0 && i % 10 === 0) await evaluate("document.querySelector('#save').click()");
  if ((await screen()).includes('package="com.google.android.documentsui"')) { cancelDialog = true; break; }
}
if (!cancelDialog) throw new Error('Диалог сохранения не открылся за 30с');
adb('shell', 'input', 'keyevent', '4');
await waitStatus('Сохранение отменено');
await evaluate("document.querySelector('#save').click()");
await clickNative(node => /(?:text="(?:Save|SAVE|Сохранить)"|resource-id="[^"]*(?:button1|action_menu_save)")/.test(node) && /enabled="true"/.test(node), 'кнопка сохранения');
await waitStatus('Файл сохранён на устройстве');
const filename = '/sdcard/Download/mechcraft-project.mcad.json';
let project;
try { project = JSON.parse(adb('shell', 'cat', filename)); }
catch (e) { throw new Error('Сохранённый проект не найден/не прочитан: ' + e.message); }
if (!project || typeof project !== 'object') throw new Error('Сохранённый проект пуст');
await evaluate("document.querySelector('#new').click()");
await evaluate("document.querySelector('#undo').click()");
const afterUndoNew = await evaluate("document.querySelector('#readout').textContent");
const undoVolume = Number(afterUndoNew.result.result.value.match(/Объём:\s*([\d.]+)/)?.[1]);
if (!(Math.abs(undoVolume - volume) < 1)) throw new Error(`Android: Undo после «Новый» потерял модель: ${undoVolume}`);
await evaluate("document.querySelector('#redo').click()");
await evaluate("document.querySelector('#open').click()");
await clickNative(node => node.includes('text="mechcraft-project.mcad.json"') && /bounds=/.test(node), 'сохранённый проект');
await pause(1500);
const pickerAfterSelection = await screen();
const openButton = findButton(pickerAfterSelection, node => /(?:text="(?:Open|OPEN|Открыть)"|resource-id="[^"]*(?:button1|action_menu_open)")/.test(node) && /enabled="true"/.test(node));
if (pickerAfterSelection.includes('package="com.google.android.documentsui"') && openButton) adb('shell', 'input', 'tap', String(openButton[0]), String(openButton[1]));
let opened;
for (let i = 0; i < 30; i++) {
  const result = await evaluate("JSON.stringify({status:document.querySelector('#status')?.textContent,readout:document.querySelector('#readout')?.textContent})");
  try { opened = JSON.parse(result.result.result.value); } catch { opened = null; }
  if (opened?.status?.includes('Проект открыт')) break;
  await pause(1000);
}
if (!opened?.status?.includes('Проект открыт')) throw new Error('Проект не открыт: ' + JSON.stringify(opened) + ' UI: ' + (await screen()).slice(0, 20000) + ' logs: ' + adb('logcat', '-d', '-s', 'MechCraft:I', 'chromium:E').slice(-6000));
const restored = Number(opened.readout.match(/Объём:\s*([\d.]+)/)?.[1]);
if (!(Math.abs(restored - volume) < 1)) throw new Error(`Объём после открытия: ${restored}, ожидался ${volume}`);
// Два настоящих касания эмулятора по холсту после выбора инструмента.
const geometry = await evaluate(`(() => {
  document.querySelector('#new').click();
  document.querySelector('#modeSketch').click();
  document.querySelector('[data-tool="rect"]').click();
  document.querySelector('#mobileView').click();
  const r = document.querySelector('#viewport').getBoundingClientRect();
  return JSON.stringify({x:r.x + r.width / 2, y:r.y + r.height / 2, width:innerWidth});
})()`);
const position = JSON.parse(geometry.result.result.value);
const size = adb('shell', 'wm', 'size').match(/(?:Override|Physical) size: (\d+)x(\d+)/);
if (!size) throw new Error('Не удалось определить размер экрана эмулятора');
const factor = Number(size[1]) / position.width;
const tap = (x, y) => adb('shell', 'input', 'tap', String(Math.round(x * factor)), String(Math.round(y * factor)));
tap(position.x - 50, position.y - 50);
tap(position.x + 50, position.y + 50);
await pause(1500);
const tree = await evaluate("document.querySelector('#tree').textContent");
if (!tree.result.result.value.includes('4 лин')) throw new Error('Touch-рисование не создало прямоугольник: ' + tree.result.result.value);
// DXF: экспорт через Android SAF и последующий импорт обратно в пустой проект.
await evaluate("document.querySelector('#exportDxf').click()");
await clickNative(node => /(?:text="(?:Save|SAVE|Сохранить)"|resource-id="[^"]*(?:button1|action_menu_save)")/.test(node) && /enabled="true"/.test(node), 'сохранение DXF');
await waitStatus('Файл сохранён на устройстве');
const dxf = adb('shell', 'cat', '/sdcard/Download/mechcraft-sketch.dxf').replace(/\r\n/g, '\n');
if (!dxf.includes('ENTITIES') || (dxf.match(/\nLINE\n/g) || []).length !== 4) throw new Error('Сохранённый DXF не содержит 4 линии');
await evaluate("document.querySelector('#new').click(); document.querySelector('#importDxf').click()");
await clickNative(node => node.includes('text="mechcraft-sketch.dxf"') && /bounds=/.test(node), 'файл DXF');
await pause(1500);
const dxfPicker = await screen();
const dxfOpen = findButton(dxfPicker, node => /(?:text="(?:Open|OPEN|Открыть)"|resource-id="[^"]*(?:button1|action_menu_open)")/.test(node) && /enabled="true"/.test(node));
if (dxfPicker.includes('package="com.google.android.documentsui"') && dxfOpen) adb('shell', 'input', 'tap', String(dxfOpen[0]), String(dxfOpen[1]));
await waitStatus('Импорт DXF:');
const dxfTree = await evaluate("document.querySelector('#tree').textContent");
if (!dxfTree.result.result.value.includes('4 лин')) throw new Error('Импортированный DXF не содержит 4 линии');

// Векторный PDF чертежа через системный диалог и проверка заголовка файла.
await evaluate("document.querySelector('#modeDrawing').click()");
await waitStatus('Чертёж построен');
await evaluate("document.querySelector('#drawingPdf').click()");
await clickNative(node => /(?:text="(?:Save|SAVE|Сохранить)"|resource-id="[^"]*(?:button1|action_menu_save)")/.test(node) && /enabled="true"/.test(node), 'сохранение PDF');
await waitStatus('Файл сохранён на устройстве');
const pdfHeader = adb('shell', 'head', '-c', '8', '/sdcard/Download/mechcraft-drawing.pdf');
if (!pdfHeader.startsWith('%PDF-')) throw new Error('Экспорт чертежа не является PDF');

// Аппаратная кнопка Back показывает подтверждение и позволяет остаться в проекте.
adb('shell', 'input', 'keyevent', '4');
await clickNative(node => /resource-id="android:id\/button2"/.test(node) && /enabled="true"/.test(node), 'кнопка «Остаться»');
await pause(500);
const afterBack = await evaluate("document.querySelector('#tree').textContent");
ws.close();
if (!afterBack.result.result.value.includes('4 лин')) throw new Error('Модель потеряна после отмены выхода');
console.log('Android emulator: модель, OCCT, touch, отмена нового проекта, проект, DXF, PDF и подтверждение выхода — ok');
