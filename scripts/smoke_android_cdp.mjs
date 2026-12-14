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
  return new Promise(resolve => { const next = ++id; requests.set(next, resolve); ws.send(JSON.stringify({id: next, method: 'Runtime.evaluate', params: { expression, returnByValue: true }})); });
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
  nav.click();
  const right = document.querySelector('.panel.right');
  if (getComputedStyle(right).display === 'none' || right.getBoundingClientRect().width < 100) return 'properties hidden';
  document.querySelector('#mobileTools').click();
  if (getComputedStyle(document.querySelector('.panel.left')).display === 'none' || getComputedStyle(right).display !== 'none') return 'tools hidden';
  document.querySelector('#mobileView').click();
  if (getComputedStyle(document.querySelector('.panel.left')).display !== 'none') return 'panel did not close';
  return 'ok';
})()`);
ws.close();
if (panelsResult.result.result.value !== 'ok') throw new Error('Мобильные панели: ' + panelsResult.result.result.value);
console.log('Android emulator: локальная страница, OCCT и мобильные панели — ok');
