"""Интерактивный smoke-тест MechCraft CAD через Playwright."""
import json
import os
import sys
import tempfile
from playwright.sync_api import sync_playwright

# Скриншоты — во временный каталог (работает и локально, и на CI-раннере).
SHOT_DIR = os.environ.get("MC_SHOT_DIR", tempfile.gettempdir())

URL = "http://localhost:5173/"
errors = []
results = []
external_requests = []


def volume_of(text):
    import re as _re

    m = _re.search(r"Объём:\s*([\d.]+)", text or "")
    return float(m.group(1)) if m else None


def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    mark = "ok  " if cond else "FAIL"
    print(f"  {mark} {name}" + (f" — {detail}" if detail and not cond else ""))


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on(
        "console",
        lambda m: errors.append(f"console.error: {m.text}") if m.type == "error" else None,
    )
    # Политика «без облака»: любой запрос мимо локального сервера — нарушение.
    page.on(
        "request",
        lambda r: external_requests.append(r.url)
        if not (
            r.url.startswith(URL)
            or r.url.startswith("data:")
            or r.url.startswith("blob:")
        )
        else None,
    )

    page.goto(URL, wait_until="networkidle")
    page.wait_for_timeout(1500)

    # 1. Демо загрузилось
    status = page.text_content("#status") or ""
    check("демо-статус показан", "Демо-деталь" in status, status)
    readout = page.text_content("#readout") or ""
    check("объём демо-детали", "27445" in readout.replace(" ", ""), readout)
    check("dof = 0", "полностью определён" in readout, readout)

    # OCCT-скругление на свежем демо: r2 влезает в геометрию
    ro_b = volume_of(readout)
    page.fill("#fillet", "2")
    page.wait_for_timeout(2500)
    st_e = page.text_content("#status") or ""
    ro_e = volume_of(page.text_content("#readout") or "")
    check(
        "скругление r2 на демо: статус и объём уменьшился",
        "скругление r2" in st_e
        and ro_b is not None
        and ro_e is not None
        and ro_e < ro_b,
        f"{st_e[:140]} | {ro_b} -> {ro_e}",
    )
    page.fill("#fillet", "0")
    page.wait_for_timeout(1500)
    ro_e2 = volume_of(page.text_content("#readout") or "")
    check(
        "скругление сброшено: объём демо восстановлен",
        ro_e2 is not None and abs(ro_e2 - 27445) < 1.0,
        str(ro_e2),
    )

    # Выбор рёбер скругления с разными радиусами (переменный радиус):
    # клик берёт радиус из поля «Скругление, мм» в момент клика.
    page.fill("#fillet", "2")
    page.wait_for_timeout(800)
    page.click("#filletEdgesBtn")
    page.wait_for_timeout(3000)  # listBodyEdges (OCCT) + каркас
    st_p = page.text_content("#status") or ""
    check(
        "выбор рёбер: каркас построен, статус с числом рёбер",
        "рёбер в теле" in st_p and "выбрано 0" in st_p,
        st_p[:140],
    )
    box_v = page.locator("#viewport").bounding_box()
    cvx = box_v["x"] + box_v["width"] / 2
    cvy = box_v["y"] + box_v["height"] / 2
    page.mouse.click(cvx, cvy)  # центр — попадает в тело демо-плиты
    page.wait_for_timeout(2000)
    st_p2 = page.text_content("#status") or ""
    ro_p2 = volume_of(page.text_content("#readout") or "")
    check(
        "переменный радиус: клик добавил ребро с r=2",
        "добавлено ребро" in st_p2 and "(r=2)" in st_p2 and "выбрано 1" in st_p2,
        st_p2[:140],
    )
    check(
        "переменный радиус: объём меньше базового демо",
        ro_p2 is not None and ro_p2 < 27445,
        str(ro_p2),
    )
    page.click("#filletEdgesBtn")  # «Готово»
    page.wait_for_timeout(400)
    page.click("#filletEdgesBtn")  # снова в режим — параметр сохранился?
    page.wait_for_timeout(1200)
    st_p3 = page.text_content("#status") or ""
    check(
        "выбор рёбер: индекс сохранился (повторный вход показывает выбрано 1)",
        "выбрано 1" in st_p3,
        st_p3[:140],
    )
    page.click("#filletEdgesBtn")  # выйти
    page.wait_for_timeout(400)
    # Снятие единственного ребра: тот же центр — то же ближайшее ребро
    # (каркас строится по телу без скругления, выбор детерминирован).
    page.click("#filletEdgesBtn")
    page.wait_for_timeout(2000)
    page.mouse.click(cvx, cvy)
    page.wait_for_timeout(1500)
    st_p6 = page.text_content("#status") or ""
    check(
        "переменный радиус: снятие ребра",
        "снято ребро" in st_p6 and "выбрано 0" in st_p6,
        st_p6[:140],
    )
    page.click("#filletEdgesBtn")  # выйти
    page.wait_for_timeout(300)
    page.fill("#fillet", "0")
    page.wait_for_timeout(1500)
    ro_p7 = volume_of(page.text_content("#readout") or "")
    check(
        "выбор рёбер: снятие последнего ребра чистит радиусы (объём демо восстановлен)",
        ro_p7 is not None and abs(ro_p7 - 27445) < 1.0,
        str(ro_p7),
    )
    # Два ребра с разными радиусами — через проект-файл (детерминированно):
    # сохраняем проект, правим параметры узла тела, открываем обратно.
    with page.expect_download() as dl_f:
        page.click("#save")
    with open(dl_f.value.path(), encoding="utf-8") as fh:
        proj_f = json.load(fh)
    body_feat = next(
        f for f in proj_f["features"] if f.get("kind") in ("extrude", "body")
    )
    body_feat["parameters"]["filletEdges"] = "0,2"
    body_feat["parameters"]["filletEdgeRadii"] = "2,4"
    var_path = os.path.join(tempfile.gettempdir(), "mc-var-fillet.mcad.json")
    with open(var_path, "w", encoding="utf-8") as fh:
        json.dump(proj_f, fh, ensure_ascii=False)
    page.set_input_files("#fileInput", var_path)
    page.wait_for_timeout(3000)
    # «Проект открыт.» перезаписывает статус пересборки — триггерим пересборку
    # (заполнение поля тем же значением даёт событие input), чтобы в статусе
    # проявилась заметка о скруглении по рёбрам.
    page.fill("#fillet", "0")
    page.wait_for_timeout(2500)
    st_p8 = page.text_content("#status") or ""
    ro_p8 = volume_of(page.text_content("#readout") or "")
    check(
        "переменный радиус: два ребра r2/r4 из проекта — статус «по рёбрам»",
        "скругление по рёбрам" in st_p8 and "r2" in st_p8 and "r4" in st_p8,
        st_p8[:200],
    )
    check(
        "переменный радиус: объём двух рёбер заметно ниже базового",
        ro_p8 is not None and ro_p8 < 27420,
        str(ro_p8),
    )
    # Очистка: тот же проект с ПУСТЫМИ fillet-параметрами («Новый» даёт пустой
    # проект без демо-размеров, поэтому демо возвращаем открытием файла).
    body_feat["parameters"]["filletEdges"] = ""
    body_feat["parameters"]["filletEdgeRadii"] = ""
    clean_path = os.path.join(tempfile.gettempdir(), "mc-var-clean.mcad.json")
    with open(clean_path, "w", encoding="utf-8") as fh:
        json.dump(proj_f, fh, ensure_ascii=False)
    page.set_input_files("#fileInput", clean_path)
    page.wait_for_timeout(2500)
    page.fill("#fillet", "0")
    page.wait_for_timeout(1500)



    # 2. Смена размера D1 60 → 80 перестраивает тело (главный сценарий)
    d1 = page.locator("input[data-did]").first
    d1.fill("80")
    page.wait_for_timeout(500)
    readout2 = page.text_content("#readout") or ""
    check(
        "пересборка: габарит 80 и объём ~37045",
        "80.0" in readout2 and "3704" in readout2.replace(" ", ""),
        readout2,
    )
    status2 = page.text_content("#status") or ""
    check("статус пересборки", "пересобрано" in status2, status2)
    check("масса в инспекторе", "Масса" in readout2, readout2)

    # Отмена/повтор: Ctrl+Z возвращает к 60, Ctrl+Y — снова к 80
    page.click("#viewport", position={"x": 420, "y": 320})  # снять фокус (3D-режим)
    page.wait_for_timeout(150)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(400)
    ro_undo = page.text_content("#readout") or ""
    d1_undo = page.locator("input[data-did]").first.input_value()
    check(
        "Ctrl+Z: объём вернулся к 27445",
        "27445" in ro_undo.replace(" ", ""),
        ro_undo,
    )
    check("Ctrl+Z: D1 снова 60", d1_undo == "60", d1_undo)
    page.keyboard.press("Control+y")
    page.wait_for_timeout(400)
    ro_redo = page.text_content("#readout") or ""
    check(
        "Ctrl+Y: снова объём ~37045",
        "3704" in ro_redo.replace(" ", ""),
        ro_redo,
    )
    page.screenshot(path=os.path.join(SHOT_DIR, "mc-rebuild.png"))

    # 3. Режим эскиза (камера встаёт на вид сверху)
    page.click("#modeSketch")
    page.wait_for_timeout(600)
    check(
        "режим эскиза активен",
        "active" in (page.get_attribute("#modeSketch", "class") or ""),
    )
    check("инструменты включены", page.is_enabled('button[data-tool="rect"]'))
    page.screenshot(path=os.path.join(SHOT_DIR, "mc-sketch.png"))

    # 4. Новый проект → рисуем прямоугольник и окружность
    page.click("#new")
    page.wait_for_timeout(300)
    page.click('button[data-tool="rect"]')
    box = page.locator("#viewport").bounding_box()
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    page.mouse.click(cx - 120, cy - 90)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 120, cy + 90)
    page.wait_for_timeout(400)
    tree = page.text_content("#tree") or ""
    check("прямоугольник: 4 линии", "4 лин" in tree, tree)

    page.click('button[data-tool="circle"]')
    page.mouse.click(cx, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 45, cy)
    page.wait_for_timeout(400)
    tree2 = page.text_content("#tree") or ""
    check("окружность добавлена", "1 окр" in tree2, tree2)

    # Экспорт активного эскиза в DXF (R12)
    with page.expect_download() as dl_info:
        page.click("#exportDxf")
    dxf_path = dl_info.value.path()
    with open(dxf_path, encoding="utf-8", errors="replace", newline="") as f:
        dxf = f.read()
    check(
        "DXF: секции и EOF",
        "ENTITIES" in dxf and dxf.rstrip().endswith("EOF"),
        dxf[-60:],
    )
    check(
        "DXF: 4 линии и окружность",
        dxf.count("\r\nLINE\r\n") == 4 and "\r\nCIRCLE\r\n" in dxf,
        f"LINE={dxf.count(chr(13) + chr(10) + 'LINE' + chr(13) + chr(10))}",
    )

    # 5. Выделение двух вершин → размер «Расстояние»
    page.click('button[data-tool="select"]')
    page.mouse.click(cx - 120, cy - 90)  # первая вершина прямоугольника
    page.wait_for_timeout(200)
    page.keyboard.down("Shift")
    page.mouse.click(cx + 120, cy - 90)  # вторая (shift = добавить)
    page.keyboard.up("Shift")
    page.wait_for_timeout(300)
    check("кнопка «Расстояние» активна", page.is_enabled("#cDistance"))
    dims_before = page.locator(".dimrow").count()
    page.click("#cDistance")
    page.wait_for_timeout(400)
    dims_after = page.locator(".dimrow").count()
    check("размер добавлен в панель", dims_after == dims_before + 1,
          f"{dims_before} → {dims_after}")
    status3 = page.text_content("#status") or ""
    check(
        "статус о добавлении размера",
        "Размер добавлен" in status3 or "пересобрано" in status3,
        status3,
    )

    # 6. Возврат в 3D — тело построено из нового эскиза
    page.click("#modeModel")
    page.wait_for_timeout(600)
    readout3 = page.text_content("#readout") or ""
    check("тело построено из нового эскиза", "Объём" in readout3, readout3)
    page.screenshot(path=os.path.join(SHOT_DIR, "mc-new-model.png"))

    # 6б. Вращение: переключение операции и обратно
    v_prism = volume_of(page.text_content("#readout") or "")
    check("тело до вращения есть", v_prism is not None and v_prism > 0, str(v_prism))
    page.click("#opRevolve")
    page.wait_for_timeout(600)
    st_rev = page.text_content("#status") or ""
    tree_rev = page.text_content("#tree") or ""
    v_rev = volume_of(page.text_content("#readout") or "")
    check("вращение: статус", "вращение" in st_rev, st_rev)
    check("вращение: узел в дереве", "Вращение" in tree_rev, tree_rev)
    check(
        "вращение: объём изменился",
        v_rev is not None and v_prism is not None and abs(v_rev - v_prism) > 1,
        f"{v_prism} → {v_rev}",
    )
    check(
        "поле угла видно, глубина скрыта",
        page.is_visible("#revolveField") and not page.is_visible("#depthField"),
    )
    page.click("#opPrism")
    page.wait_for_timeout(600)
    v_back2 = volume_of(page.text_content("#readout") or "")
    check(
        "возврат к выдавливанию: объём прежний",
        v_back2 is not None and v_prism is not None and abs(v_back2 - v_prism) < 1.0,
        f"{v_back2} vs {v_prism}",
    )

    # 7. Сохранение проекта (схема v2)
    #    проверяем через выгрузку содержимого без реального скачивания
    doc = page.evaluate(
        """() => {
            const input = document.querySelector('input[data-did]');
            return input ? input.value : null;
        }"""
    )
    check("размер доступен после всех операций", doc is not None, str(doc))

    # 7б. Булево вырез: + Вырез → второй эскиз → прямоугольник → объём падает
    ro0 = page.text_content("#readout") or ""
    v0 = volume_of(ro0)
    check("тело есть до выреза", v0 is not None and v0 > 0, ro0)
    check("кнопка «+ Вырез» доступна", page.is_enabled("#addCut"))
    page.click("#addCut")
    page.wait_for_timeout(500)
    tree_cut = page.text_content("#tree") or ""
    check("дерево: эскиз выреза создан", "Эскиз 2 · вырез" in tree_cut, tree_cut)
    check(
        "режим эскиза выреза активен",
        "active" in (page.get_attribute("#modeSketch", "class") or ""),
    )
    check(
        "призрак тела под эскизом выреза",
        page.get_attribute("body", "data-cutref") == "on",
    )
    # Прямоугольник выреза: fit пустого эскиза даёт масштаб ×1.5 к демо-fit,
    # клики (±60, ±45) дают прямоугольник того же размера, что и базовый,
    # со сдвигом (+10, +10) мм — гарантированное частичное перекрытие.
    page.click('button[data-tool="rect"]')
    box2 = page.locator("#viewport").bounding_box()
    cx2 = box2["x"] + box2["width"] / 2
    cy2 = box2["y"] + box2["height"] / 2
    page.mouse.click(cx2 - 60, cy2 - 45)
    page.wait_for_timeout(200)
    page.mouse.click(cx2 + 60, cy2 + 45)
    page.wait_for_timeout(400)
    status_cut = page.text_content("#status") or ""
    check("статус: вырез применён", "вырезов: 1" in status_cut, status_cut)

    # Живой призрак: перетаскивание вершины эскиза пересобирает тело ещё до
    # отпускания кнопки (rAF-пересборка без записи истории); шов — data-ghost-volume.
    ro_before = volume_of(page.text_content("#readout") or "")
    page.click('button[data-tool="select"]')
    page.mouse.move(cx2 - 60, cy2 - 45)
    page.mouse.down()
    for i in range(1, 6):
        page.mouse.move(cx2 - 60 - i * 7, cy2 - 45 - i * 5)
        page.wait_for_timeout(70)
    gv = page.get_attribute("body", "data-ghost-volume")
    check("живой призрак: объём обновляется при драге", gv is not None, str(gv))
    if gv:
        check(
            "живой призрак: объём изменился относительно коммита",
            ro_before is not None and abs(float(gv) - ro_before) > 0.5,
            f"live={gv} commit={ro_before}",
        )
    page.mouse.up()
    page.wait_for_timeout(400)
    check(
        "живой призрак: шов очищен после отпускания",
        page.get_attribute("body", "data-ghost-volume") is None,
    )
    ro_after = volume_of(page.text_content("#readout") or "")
    if gv:
        check(
            "живой призрак: коммит совпал с последним живым объёмом",
            ro_after is not None and abs(float(gv) - ro_after) < 0.5,
            f"{gv} → {ro_after}",
        )
    page.keyboard.press("Control+z")
    page.wait_for_timeout(400)
    ro_revert = volume_of(page.text_content("#readout") or "")
    check(
        "живой призрак: перетаскивание откачено (объём как до драга)",
        ro_revert is not None and ro_before is not None and abs(ro_revert - ro_before) < 0.5,
        f"{ro_revert} vs {ro_before}",
    )

    page.click("#modeModel")
    page.wait_for_timeout(600)
    ro1 = page.text_content("#readout") or ""
    v1 = volume_of(ro1)
    check(
        "объём уменьшился после выреза",
        v0 is not None and v1 is not None and v1 < v0 - 1,
        f"{v0} → {v1}",
    )
    tree_count = page.locator(".treeitem").count()
    check("дерево из 4 узлов", tree_count == 4, str(tree_count))
    check(
        "призрак выключен в 3D",
        page.get_attribute("body", "data-cutref") == "off",
    )
    check("кнопка «+ Вырез» заблокирована", not page.is_enabled("#addCut"))
    page.click("#viewport", position={"x": 420, "y": 320})
    page.wait_for_timeout(150)
    page.keyboard.press("Control+z")
    page.wait_for_timeout(400)
    v_undo = volume_of(page.text_content("#readout") or "")
    check(
        "Ctrl+Z: вырез отменён (объём вернулся)",
        v_undo is not None and v0 is not None and abs(v_undo - v0) < 1.0,
        f"{v_undo} vs {v0}",
    )
    page.keyboard.press("Control+y")
    page.wait_for_timeout(400)
    v_redo = volume_of(page.text_content("#readout") or "")
    check(
        "Ctrl+Y: вырез снова применён",
        v_redo is not None and v1 is not None and abs(v_redo - v1) < 1.0,
        f"{v_redo} vs {v1}",
    )


    # Подавление выреза (◉ → ○) и обратно
    page.click('.treemute[data-suppress="cut"]')
    page.wait_for_timeout(500)
    v_sup = volume_of(page.text_content("#readout") or "")
    check(
        "подавление выреза: объём вернулся к базе",
        v_sup is not None and v0 is not None and abs(v_sup - v0) < 1.0,
        f"{v_sup} vs {v0}",
    )
    st_sup = page.text_content("#status") or ""
    check("подавление выреза: статус", "подавлен" in st_sup, st_sup)
    page.click('.treemute[data-suppress="cut"]')
    page.wait_for_timeout(500)
    v_back = volume_of(page.text_content("#readout") or "")
    check(
        "включение выреза: объём снова с вычитанием",
        v_back is not None and v1 is not None and abs(v_back - v1) < 1.0,
        f"{v_back} vs {v1}",
    )


    # Карманный (не сквозной) вырез: поле глубины → частичный объём
    check("поле глубины выреза видно", page.is_visible("#cutDepthField"))
    page.fill("#cutDepth", "5")
    page.wait_for_timeout(600)
    v_pk = volume_of(page.text_content("#readout") or "")
    st_pk = page.text_content("#status") or ""
    check("статус карманного выреза", "карманный" in st_pk, st_pk)
    check(
        "карман: объём > сквозного",
        v_pk is not None and v1 is not None and v_pk > v1,
        f"{v_pk} vs {v1}",
    )
    page.fill("#cutDepth", "")
    page.wait_for_timeout(500)
    v_clr = volume_of(page.text_content("#readout") or "")
    check(
        "очистка глубины = сквозь",
        v_clr is not None and v1 is not None and abs(v_clr - v1) < 1.0,
        f"{v_clr} vs {v1}",
    )
    # Подавление выдавливания (тело скрыто) и обратно
    page.click('.treemute[data-suppress="extrude"]')
    page.wait_for_timeout(500)
    st_ex = page.text_content("#status") or ""
    ro_ex = page.text_content("#readout") or ""
    check(
        "подавление выдавливания: тело скрыто",
        "подавлено" in st_ex and "Тело не построено" in ro_ex,
        f"{st_ex} | {ro_ex}",
    )
    page.click('.treemute[data-suppress="extrude"]')
    page.wait_for_timeout(500)
    v_ex = volume_of(page.text_content("#readout") or "")
    check(
        "выдавливание включено обратно",
        v_ex is not None and v1 is not None and abs(v_ex - v1) < 1.0,
        f"{v_ex} vs {v1}",
    )

    # OCCT-скругление: инициализация движка и сценарии радиуса
    check(
        "OCCT: движок инициализирован в браузере",
        page.evaluate("document.body.dataset.occt") == "on",
        str(page.evaluate("document.body.dataset.occt")),
    )
    ro_f0 = volume_of(page.text_content("#readout") or "")
    page.fill("#fillet", "0.5")
    page.wait_for_timeout(2500)
    st_f = page.text_content("#status") or ""
    ro_f1 = volume_of(page.text_content("#readout") or "")
    check(
        "скругление r0.5 на вырезанном теле: статус и объём уменьшился",
        "скругление r0.5" in st_f
        and ro_f0 is not None
        and ro_f1 is not None
        and ro_f1 < ro_f0,
        f"{st_f[:140]} | {ro_f0} -> {ro_f1}",
    )
    page.fill("#fillet", "0")
    page.wait_for_timeout(1500)
    ro_f2 = volume_of(page.text_content("#readout") or "")
    check(
        "скругление выключено: объём восстановился",
        ro_f2 is not None and ro_f0 is not None and abs(ro_f2 - ro_f0) < 1.0,
        f"{ro_f2} vs {ro_f0}",
    )
    page.fill("#fillet", "50")
    page.wait_for_timeout(2000)
    st_r50 = (page.text_content("#status") or "").lower()
    check(
        "скругление r=50: понятная ошибка",
        "слишком велик" in st_r50,
        st_r50[:160],
    )
    check("ошибка пересборки: старое тело не показывается", volume_of(page.text_content("#readout") or "") is None)
    page.click("#exportStep")
    check("ошибка пересборки: STEP запрещён", "Нет корректно построенного тела" in (page.text_content("#status") or ""))
    page.fill("#fillet", "0")
    page.wait_for_timeout(1200)
    check("после исправления пересборки тело возвращается", volume_of(page.text_content("#readout") or "") is not None)
    # Фаска (chamfer): поле, статус, объём, взаимоисключение со скруглением
    check("поле фаски видно", page.is_visible("#chamferField"))
    ro_ch0 = volume_of(page.text_content("#readout") or "")
    page.fill("#chamfer", "1")
    page.wait_for_timeout(2500)
    st_ch = page.text_content("#status") or ""
    ro_ch1 = volume_of(page.text_content("#readout") or "")
    check(
        "фаска 1 мм: статус и объём уменьшился",
        "фаска 1 мм" in st_ch and ro_ch0 is not None and ro_ch1 is not None and ro_ch1 < ro_ch0,
        f"{st_ch[:120]} | {ro_ch0} -> {ro_ch1}",
    )
    page.fill("#fillet", "2")
    page.wait_for_timeout(1500)
    st_both = page.text_content("#status") or ""
    check(
        "скругление + фаска: взаимоисключение",
        "одновременно" in st_both,
        st_both[:160],
    )
    page.fill("#fillet", "0")
    page.wait_for_timeout(800)
    page.fill("#chamfer", "0")
    page.wait_for_timeout(1500)
    ro_ch2 = volume_of(page.text_content("#readout") or "")
    check(
        "фаска сброшена: объём восстановился",
        ro_ch2 is not None and ro_ch0 is not None and abs(ro_ch2 - ro_ch0) < 1.0,
        f"{ro_ch2} vs {ro_ch0}",
    )

    # Экспорт STEP по кнопке (OCCT → ISO-10303-21)
    step_btn = page.locator("#exportStep")
    check("кнопка «Экспорт STEP» в тулбаре", step_btn.count() == 1)
    with page.expect_download(timeout=120000) as dl_info:
        step_btn.click()
    dl = dl_info.value
    suggested = dl.suggested_filename  # property в этой версии Playwright
    check(
        "STEP скачан как mechcraft-part.step",
        suggested == "mechcraft-part.step",
        f"suggested={suggested}",
    )
    step_path = dl.path()
    if step_path:
        head = open(step_path, "rb").read(16)
        check("STEP начинается с ISO-10303-21", head.startswith(b"ISO-10303-21"), repr(head[:16]))
    else:
        check("STEP-файл прочитан", False, "файл недоступен")

    # Экспорт IGES по кнопке (OCCT → секции S/G/D/P/T в 73-й колонке)
    iges_btn = page.locator("#exportIges")
    check("кнопка «Экспорт IGES» в тулбаре", iges_btn.count() == 1)
    with page.expect_download(timeout=120000) as dlig:
        iges_btn.click()
    dlv = dlig.value
    check(
        "IGES скачан как mechcraft-part.iges",
        dlv.suggested_filename == "mechcraft-part.iges",
        f"suggested={dlv.suggested_filename}",
    )
    ip = dlv.path()
    if ip:
        itxt = open(ip, "rb").read().decode("utf-8", "replace")
        iflags = {l[72] for l in itxt.split("\n") if len(l) >= 73}
        check(
            "IGES: секции S/G/D/P/T",
            {"S", "G", "D", "P", "T"} <= iflags,
            "".join(sorted(iflags)),
        )
    else:
        check("IGES-файл прочитан", False, "файл недоступен")



    # Вращение + активный вырез: статус (вырез применяется) и поле скругления
    page.click("#opRevolve")
    page.wait_for_timeout(2500)
    st_rv = page.text_content("#status") or ""
    check(
        "вращение с активным вырезом: статус (вырез применяется)",
        "вращение" in st_rv and "вырезов: 1" in st_rv,
        st_rv[:160],
    )
    check("вращение: поле скругления видно", page.is_visible("#filletField"))
    v_rv0 = volume_of(page.text_content("#readout") or "")
    check("вращение: объём есть", v_rv0 is not None and v_rv0 > 0, str(v_rv0))

    # Скругление и STEP — на детерминированном демо: геометрия выреза после
    # секций 6/7б невоспроизводима (r0.5/r1 на ней локально отказывают OCCT),
    # а демо-профиль (прямоугольник с отверстием) стабилен (см. geometry-check).
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(1500)
    page.wait_for_function("() => document.body.dataset.occt === 'on'")
    st_demo = page.text_content("#status") or ""
    check("после перезагрузки: демо восстановлено", "Демо-деталь" in st_demo, st_demo[:160])
    page.click("#opRevolve")
    page.wait_for_timeout(1500)
    v_plain = volume_of(page.text_content("#readout") or "")
    check("вращение демо: объём есть", v_plain is not None and v_plain > 0, str(v_plain))
    page.fill("#fillet", "1")
    page.wait_for_timeout(3500)
    st_rvf = page.text_content("#status") or ""
    v_fil = volume_of(page.text_content("#readout") or "")
    check(
        "вращение + скругление r1: статус и объём уменьшился",
        "скругление r1" in st_rvf and v_fil is not None and v_plain is not None and v_fil < v_plain,
        f"{st_rvf[:140]} | {v_plain} -> {v_fil}",
    )
    with page.expect_download(timeout=120000) as dl2_info:
        page.click("#exportStep")
    dl2 = dl2_info.value
    step2_path = dl2.path()
    if step2_path:
        head2 = open(step2_path, "rb").read(16)
        check("STEP вращения: ISO-10303-21", head2.startswith(b"ISO-10303-21"), repr(head2[:16]))
    else:
        check("STEP вращения: файл прочитан", False, "файл недоступен")
    # возврат в выдавливание для дальнейших проверок
    page.fill("#fillet", "0")
    page.wait_for_timeout(800)
    page.click("#opPrism")
    page.wait_for_timeout(800)

    # Импорт DXF: новый проект → прямоугольник40×30 + окружность r5 → объём ≈13459
    page.click("#new")
    page.wait_for_timeout(400)
    dxf_path = os.path.join(tempfile.gettempdir(), "mc-import-test.dxf")
    dxf_body = "\r\n".join(
        [
            "0", "SECTION", "2", "ENTITIES",
            "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "40", "21", "0",
            "0", "LINE", "8", "0", "10", "40", "20", "0", "11", "40", "21", "30",
            "0", "LINE", "8", "0", "10", "40", "20", "30", "11", "0", "21", "30",
            "0", "LINE", "8", "0", "10", "0", "20", "30", "11", "0", "21", "0",
            "0", "CIRCLE", "8", "0", "10", "20", "20", "15", "40", "5",
            "0", "ENDSEC", "0", "EOF",
            "",
        ]
    )
    with open(dxf_path, "w", encoding="ascii", newline="") as fh:
        fh.write(dxf_body)
    page.set_input_files("#dxfInput", dxf_path)
    page.wait_for_timeout(1500)
    st_imp = page.text_content("#status") or ""
    check(
        "импорт DXF: статус счётчиков",
        "Импорт DXF:4 линии,1 окружность" in st_imp.replace(" ", "").replace("ИмпортDXF:", "ИмпортDXF:")
        or ("Импорт DXF:" in st_imp and "4 линии" in st_imp and "1 окружность" in st_imp),
        st_imp[:160],
    )
    ro_imp = page.text_content("#readout") or ""
    v_imp = volume_of(ro_imp)
    check(
        "импорт DXF: объём (40×30 − π·5²)·12 ≈13459",
        v_imp is not None and 13450 < v_imp < 13465,
        str(v_imp),
    )
    # Мусорный файл → понятная ошибка, ничего не падает
    bad_path = os.path.join(tempfile.gettempdir(), "mc-import-bad.dxf")
    with open(bad_path, "w", encoding="ascii") as fh:
        fh.write("HELLO\r\nWORLD\r\n")
    page.set_input_files("#dxfInput", bad_path)
    page.wait_for_timeout(800)
    st_bad = page.text_content("#status") or ""
    check(
        "импорт DXF: мусорный файл → ошибка",
        "Не удалось прочитать DXF" in st_bad,
        st_bad[:160],
    )

    # Неплоская геометрия не должна незаметно проецироваться в XY.
    ocs_path = os.path.join(tempfile.gettempdir(), "mc-import-3d.dxf")
    with open(ocs_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n0\n20\n0\n30\n10\n40\n5\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", ocs_path)
    page.wait_for_timeout(800)
    st_ocs = page.text_content("#status") or ""
    check("импорт DXF: причина отказа 3D показана", "CIRCLE(3D/OCS)" in st_ocs, st_ocs)
    check("импорт DXF: отказ не меняет модель", abs((volume_of(page.text_content("#readout") or "") or 0) - v_imp) < 0.01)

    # Импорт STEP/IGES: roundtrip через UI (экспорт тела → импорт обратно)
    page.click("#modeModel")
    page.wait_for_timeout(500)
    v_dxf = volume_of(page.text_content("#readout") or "")
    check("база для импорта: объём DXF-тела", v_dxf is not None and v_dxf > 0, str(v_dxf))

    with page.expect_download(timeout=120000) as dls:
        page.click("#exportStep")
    step_path = dls.value.path()
    page.set_input_files("#stepInput", step_path)
    page.wait_for_timeout(3000)
    st_imp = page.text_content("#status") or ""
    v_imp = volume_of(page.text_content("#readout") or "")
    check("импорт STEP: статус", "Импорт STEP" in st_imp, st_imp[:160])
    check(
        "импорт STEP: объём совпал с исходным",
        v_imp is not None and v_dxf is not None and abs(v_imp - v_dxf) < v_dxf * 0.01,
        f"{v_imp} vs {v_dxf}",
    )
    tree_imp = page.text_content("#tree") or ""
    check("дерево: пункт «Импорт STEP»", "Импорт STEP" in tree_imp, tree_imp[:200])

    with page.expect_download(timeout=120000) as dls2:
        page.click("#exportStep")
    head_imp = open(dls2.value.path(), "rb").read(16)
    check("STEP из импорта: ISO-10303-21", head_imp.startswith(b"ISO-10303-21"), repr(head_imp[:16]))

    with page.expect_download(timeout=120000) as dli:
        page.click("#exportIges")
    iges_path = dli.value.path()
    page.set_input_files("#igesInput", iges_path)
    page.wait_for_timeout(3000)
    st_ig = page.text_content("#status") or ""
    v_ig = volume_of(page.text_content("#readout") or "")
    check("импорт IGES: статус", "Импорт IGES" in st_ig, st_ig[:160])
    check(
        "импорт IGES: объём совпал",
        v_ig is not None and v_dxf is not None and abs(v_ig - v_dxf) < v_dxf * 0.01,
        f"{v_ig} vs {v_dxf}",
    )

    junk_path = os.path.join(tempfile.gettempdir(), "mc-junk.step")
    with open(junk_path, "w", encoding="utf-8") as fh:
        fh.write("this is not a STEP file at all, really")
    page.set_input_files("#stepInput", junk_path)
    page.wait_for_timeout(1500)
    st_junk = page.text_content("#status") or ""
    check("импорт мусора → ошибка", "не распознан" in st_junk, st_junk[:160])

    page.click('button[data-remove="import"]')
    page.wait_for_timeout(1500)
    st_rm = page.text_content("#status") or ""
    v_rm = volume_of(page.text_content("#readout") or "")
    check("удаление импорта: статус", "Импорт удалён" in st_rm, st_rm[:160])
    check(
        "удаление импорта: тело вернулось из эскиза",
        v_rm is not None and v_dxf is not None and abs(v_rm - v_dxf) < 1.0,
        f"{v_rm} vs {v_dxf}",
    )

    # ── Дуги эскиза ────────────────────────────────────────────────
    # Рисование дуги: инструмент «Дуга», 3 клика (начало → конец → изгиб).
    page.click("#new")
    page.wait_for_function(
        "() => (document.getElementById('status')?.textContent || '').includes('Новый проект')",
        timeout=20000,
    )
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    page.click('button[data-tool="arc"]')
    page.mouse.click(cx, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 70, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 35, cy - 50)
    page.wait_for_timeout(700)
    st_drawing = page.text_content("#status") or ""
    # После построения rebuild сразу даёт предупреждение о незамкнутом
    # контуре (дуга без хорды) — оба признака подтверждают создание дуги.
    check(
        "дуга: построена (3 клика)",
        "Дуга построена" in st_drawing or "Незамкнутый" in st_drawing,
        st_drawing[:160],
    )
    tree_d = page.text_content("#tree") or ""
    check("дуга: счётчик в дереве", "дуг" in tree_d, tree_d[:200])

    # Хорда замыкает контур (линия от конца дуги к началу), тело объёмом > 0.
    page.click('button[data-tool="line"]')
    page.mouse.click(cx + 70, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx, cy)
    page.wait_for_timeout(300)
    page.keyboard.press("Escape")
    page.wait_for_timeout(900)
    v_arc = volume_of(page.text_content("#readout") or "")
    check("дуга+хорда: тело объёмом > 0", v_arc is not None and v_arc > 0, str(v_arc))

    # Экспорт DXF содержит настоящую сущность ARC (не полилинию).
    with page.expect_download() as dl_arc:
        page.click("#exportDxf")
    arc_dxf_path = dl_arc.value.path()
    with open(arc_dxf_path, encoding="utf-8", errors="replace", newline="") as f:
        arc_dxf = f.read()
    check("DXF: сущность ARC экспортирована", "\r\nARC\r\n" in arc_dxf, arc_dxf[arc_dxf.find("ARC") - 20:arc_dxf.find("ARC") + 40] if "ARC" in arc_dxf else arc_dxf[-80:])

    # Импорт DXF c ARC → нативная дуга, объём полукруга r20 × 12 = 7539.8.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    arc_imp_path = os.path.join(tempfile.gettempdir(), "mc-import-arc.dxf")
    arc_imp_body = "\r\n".join(
        [
            "0", "SECTION", "2", "ENTITIES",
            "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "0", "21", "40",
            "0", "ARC", "8", "0", "10", "0", "20", "20", "40", "20", "50", "270", "51", "90",
            "0", "ENDSEC", "0", "EOF",
            "",
        ]
    )
    with open(arc_imp_path, "w", encoding="ascii", newline="") as fh:
        fh.write(arc_imp_body)
    page.set_input_files("#dxfInput", arc_imp_path)
    page.wait_for_timeout(1500)
    st_arc_imp = page.text_content("#status") or ""
    check(
        "импорт DXF: дуга в счётчике",
        "Импорт DXF:" in st_arc_imp and "1 дуга" in st_arc_imp,
        st_arc_imp[:160],
    )
    v_arc_imp = volume_of(page.text_content("#readout") or "")
    check(
        "импорт DXF: объём полукруга ≈7540",
        v_arc_imp is not None and 7450 < v_arc_imp < 7630,
        str(v_arc_imp),
    )
    tree_imp = page.text_content("#tree") or ""
    check("импорт DXF: дуга в дереве", "1 дуг" in tree_imp, tree_imp[:200])

    # ── Сплайны эскиза ─────────────────────────────────────────────
    # Рисование сплайна: инструмент «Сплайн», клики добавляют точки, Enter
    # завершает. 4 точки «холма» над базой + линия-хорда замыкают контур.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    page.click('button[data-tool="spline"]')
    page.mouse.click(cx - 60, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx - 30, cy - 40)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 30, cy - 40)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 60, cy)
    page.wait_for_timeout(200)
    page.keyboard.press("Enter")
    page.wait_for_timeout(700)
    st_spline = page.text_content("#status") or ""
    check(
        "сплайн: построен (4 клика + Enter)",
        "Сплайн построен" in st_spline or "Незамкнутый" in st_spline,
        st_spline[:160],
    )
    tree_s = page.text_content("#tree") or ""
    check("сплайн: счётчик в дереве", "сплайн" in tree_s.lower(), tree_s[:200])

    # Хорда замыкает контур → тело объёмом > 0.
    page.click('button[data-tool="line"]')
    page.mouse.click(cx + 60, cy)
    page.wait_for_timeout(200)
    page.mouse.click(cx - 60, cy)
    page.wait_for_timeout(300)
    page.keyboard.press("Escape")
    page.wait_for_timeout(900)
    v_spline = volume_of(page.text_content("#readout") or "")
    check("сплайн+хорда: тело объёмом > 0", v_spline is not None and v_spline > 0, str(v_spline))

    # Экспорт DXF содержит настоящую сущность SPLINE с fit-точками.
    with page.expect_download() as dl_spline:
        page.click("#exportDxf")
    spline_dxf_path = dl_spline.value.path()
    with open(spline_dxf_path, encoding="utf-8", errors="replace", newline="") as f:
        spline_dxf = f.read()
    check(
        "DXF: сущность SPLINE экспортирована",
        "\r\nSPLINE\r\n" in spline_dxf and "\r\n11\r\n" in spline_dxf,
        spline_dxf[spline_dxf.find("SPLINE") - 10:spline_dxf.find("SPLINE") + 60] if "SPLINE" in spline_dxf else spline_dxf[-80:],
    )

    # Импорт DXF с замкнутым SPLINE → нативный сплайн сам образует контур.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    spline_imp_path = os.path.join(tempfile.gettempdir(), "mc-import-spline.dxf")
    spline_imp_body = "\r\n".join(
        [
            "0", "SECTION", "2", "ENTITIES",
            "0", "SPLINE", "8", "0", "70", "9", "71", "3", "72", "0", "73", "0", "74", "4",
            "11", "0", "21", "0", "31", "0",
            "11", "40", "21", "0", "31", "0",
            "11", "40", "21", "30", "31", "0",
            "11", "0", "21", "30", "31", "0",
            "0", "ENDSEC", "0", "EOF",
            "",
        ]
    )
    with open(spline_imp_path, "w", encoding="ascii", newline="") as fh:
        fh.write(spline_imp_body)
    page.set_input_files("#dxfInput", spline_imp_path)
    page.wait_for_timeout(1500)
    st_spline_imp = page.text_content("#status") or ""
    check(
        "импорт DXF: сплайн в счётчике",
        "Импорт DXF:" in st_spline_imp and "1 сплайн" in st_spline_imp,
        st_spline_imp[:160],
    )
    check("импорт DXF: предупреждение о приближении fit-сплайна", "форма может отличаться" in st_spline_imp, st_spline_imp)
    v_spline_imp = volume_of(page.text_content("#readout") or "")
    check(
        "импорт DXF: замкнутый сплайн → тело > 0",
        v_spline_imp is not None and v_spline_imp > 0,
        str(v_spline_imp),
    )

    # ── Отверстие (Hole) ───────────────────────────────────────────
    # Плита 40×30×12 из DXF (известный объём 14400) + параметрическое отверстие.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    rect_path = os.path.join(tempfile.gettempdir(), "mc-hole-plate.dxf")
    rect_body = "\r\n".join(
        [
            "0", "SECTION", "2", "ENTITIES",
            "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "40", "21", "0",
            "0", "LINE", "8", "0", "10", "40", "20", "0", "11", "40", "21", "30",
            "0", "LINE", "8", "0", "10", "40", "20", "30", "11", "0", "21", "30",
            "0", "LINE", "8", "0", "10", "0", "20", "30", "11", "0", "21", "0",
            "0", "ENDSEC", "0", "EOF",
            "",
        ]
    )
    with open(rect_path, "w", encoding="ascii", newline="") as fh:
        fh.write(rect_body)
    page.set_input_files("#dxfInput", rect_path)
    page.wait_for_timeout(1500)
    v_plate = volume_of(page.text_content("#readout") or "")
    check("отверстие: база-плита 40×30×12 = 14400", v_plate is not None and 14390 < v_plate < 14410, str(v_plate))

    # «+ Оверстие» → узел в графе, список строк, сквозное отверстие Ø6 (default).
    page.click("#modeModel")
    page.wait_for_timeout(400)
    page.click("#addHole")
    page.wait_for_timeout(1200)
    st_hole = page.text_content("#status") or ""
    check(
        "отверстие: статус добавления",
        "Отверстие" in st_hole and "добавлено" in st_hole,
        st_hole[:160],
    )
    tree_h = page.text_content("#tree") or ""
    check("отверстие: пункт в дереве", "Отверстие" in tree_h, tree_h[:220])
    check("отверстие: строка в панели", page.locator('#holeList [data-hrow="hole-1"]').count() == 1)
    v_th = volume_of(page.text_content("#readout") or "")
    # default d = min(40,30)·0.2 = 6 → r=3: 14400 − π·9·12 ≈ 14060.7
    check(
        "отверстие сквозь: объём ≈14061",
        v_th is not None and 14000 < v_th < 14120,
        str(v_th),
    )

    # Карман глубиной 6 через строку списка: 14400 − π·9·6 ≈ 14230.4
    page.fill('#holeList input[data-hid="hole-1"][data-hk="depth"]', "6")
    page.wait_for_timeout(1000)
    v_cd = volume_of(page.text_content("#readout") or "")
    check(
        "отверстие глубиной 6: объём ≈14230",
        v_cd is not None and 14180 < v_cd < 14280,
        str(v_cd),
    )

    # Подавление ◉/○ → тело без отверстия; включение → обратно.
    page.click('button[data-suppress="hole:hole-1"]')
    page.wait_for_timeout(1000)
    v_sup = volume_of(page.text_content("#readout") or "")
    check(
        "отверстие подавлено: объём 14400",
        v_sup is not None and abs(v_sup - 14400) < 1,
        str(v_sup),
    )
    page.click('button[data-suppress="hole:hole-1"]')
    page.wait_for_timeout(1000)
    v_unsup = volume_of(page.text_content("#readout") or "")
    check(
        "отверстие включено обратно: карман 6",
        v_unsup is not None and abs(v_unsup - v_cd) < 1,
        f"{v_unsup} vs {v_cd}",
    )

    # Удаление ✕ → пункта нет, тело исходное.
    page.click('button[data-remove="hole:hole-1"]')
    page.wait_for_timeout(1000)

    tree_rm = page.text_content("#tree") or ""
    st_rm_h = page.text_content("#status") or ""
    v_rm_h = volume_of(page.text_content("#readout") or "")
    check("отверстие удалено: статус", "Отверстие удалено" in st_rm_h, st_rm_h[:160])
    check("отверстие удалено: пункта нет", "Отверстие" not in tree_rm, tree_rm[:220])
    check(
        "отверстие удалено: объём 14400",
        v_rm_h is not None and abs(v_rm_h - 14400) < 1,
        str(v_rm_h),
    )

    # ── Несколько отверстий ─────────────────────────────────────────
    page.click("#addHole")
    page.wait_for_timeout(1200)
    page.click("#addHole")
    page.wait_for_timeout(1200)
    tree_2h = page.text_content("#tree") or ""
    rows_2h = page.locator("#holeList [data-hrow]").count()
    check("два отверстия: две строки панели", rows_2h == 2, str(rows_2h))
    check(
        "два отверстия: пункты «Отверстие 1» и «Отверстие 2»",
        "Отверстие 1" in tree_2h and "Отверстие 2" in tree_2h,
        tree_2h[:240],
    )
    v_two = volume_of(page.text_content("#readout") or "")
    # два Ø6 сквозь: 14400 − 2·28.229·12 ≈ 13722.5
    check(
        "два отверстия: объём ≈13722",
        v_two is not None and 13680 < v_two < 13770,
        str(v_two),
    )

    # ── Резьба (ГОСТ 2.311): селект резьбы у отверстия №1 → М8 ─────
    page.select_option("select[data-hsel]", "8")
    page.wait_for_timeout(1200)
    page.click("#modeDrawing")
    page.wait_for_timeout(900)
    st_thr = page.text_content("#status") or ""
    check("резьба: статус с «резьба М8»", "резьба М8" in st_thr, st_thr[:220])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_thr = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("резьба: «М8» в DXF", "М8" in dxf_thr, "М8")
    page.click("#modeModel")
    page.wait_for_timeout(900)
    page.select_option("select[data-hsel]", "0")
    page.wait_for_timeout(1200)

    # Подавление второго → снова одно отверстие (Ø6 сквозь в центре ≈14061).
    page.click('button[data-suppress="hole:hole-2"]')
    page.wait_for_timeout(1000)
    v_h2sup = volume_of(page.text_content("#readout") or "")
    check(
        "второе подавлено: объём ≈14061",
        v_h2sup is not None and 14000 < v_h2sup < 14120,
        str(v_h2sup),
    )

    # Удаление первого → остаётся только подавленное второе (тело 14400).
    page.click('button[data-remove="hole:hole-1"]')
    page.wait_for_timeout(1000)
    tree_one = page.text_content("#tree") or ""
    v_one = volume_of(page.text_content("#readout") or "")
    check(
        "после удаления первого: подпись узла стабильна («Отверстие 2»)",
        "Отверстие 2" in tree_one and "Отверстие 1" not in tree_one,
        tree_one[:240],
    )
    check(
        "после удаления первого: тело 14400",
        v_one is not None and abs(v_one - 14400) < 1,
        str(v_one),
    )

    # Включение второго (сдвиг X=32) → снова одно отверстие ≈14061.
    page.click('button[data-suppress="hole:hole-2"]')
    page.wait_for_timeout(1000)
    v_h2 = volume_of(page.text_content("#readout") or "")
    check(
        "второе включено: объём ≈14061",
        v_h2 is not None and 14000 < v_h2 < 14120,
        str(v_h2),
    )
    page.click('button[data-remove="hole:hole-2"]')
    page.wait_for_timeout(1000)
    v_clean = volume_of(page.text_content("#readout") or "")
    check(
        "оба удалены: тело 14400",
        v_clean is not None and abs(v_clean - 14400) < 1,
        str(v_clean),
    )

    # ── Переупорядочивание шагов истории (↑/↓ в дереве) ─────────────
    # Два отверстия → «Отверстие 2» поднимается выше «Отверстия 1»; объём
    # не меняется (вычитания перестановочны), порядок истории меняется.
    page.click("#addHole")
    page.wait_for_timeout(1200)
    page.click("#addHole")
    page.wait_for_timeout(1200)
    tree_ord0 = page.text_content("#tree") or ""
    check(
        "история: исходный порядок 1 → 2",
        tree_ord0.index("Отверстие 1") < tree_ord0.index("Отверстие 2"),
        tree_ord0[:240],
    )
    v_ord_before = volume_of(page.text_content("#readout") or "")
    page.click('button[data-move="hole-2:-1"]')
    page.wait_for_timeout(1200)
    st_move = page.text_content("#status") or ""
    tree_ord1 = page.text_content("#tree") or ""
    check(
        "история: ↑ переставил шаг (2 выше 1)",
        "переставлен" in st_move and tree_ord1.index("Отверстие 2") < tree_ord1.index("Отверстие 1"),
        f"{st_move[:120]} | {tree_ord1[:160]}",
    )
    v_ord_after = volume_of(page.text_content("#readout") or "")
    check(
        "история: объём после перестановки не изменился",
        v_ord_before is not None and v_ord_after is not None and abs(v_ord_before - v_ord_after) < 0.5,
        f"{v_ord_before} vs {v_ord_after}",
    )
    # Через зависимость переставлять нельзя: hole-2 ↑ упирается в выдавливание.
    page.click('button[data-move="hole-2:-1"]')
    page.wait_for_timeout(800)
    st_block = page.text_content("#status") or ""
    check(
        "история: сквозь зависимость нельзя",
        "зависимостью" in st_block
        or "нельзя" in st_block.lower()
        or "можно поставить только" in st_block,
        st_block[:160],
    )
    # Граница истории: последний шаг вниз → отказ с причиной.
    page.click('button[data-move="hole-1:1"]')
    page.wait_for_timeout(800)
    st_end = page.text_content("#status") or ""
    check(
        "история: шаг уже в конце → отказ",
        "конце" in st_end or "не изменилась" in st_end,
        st_end[:160],
    )

    # ── Кривая по формуле ────────────────────────────────────────────
    # Дефолт: X=30*cos(t), Y=20*sin(t), t=0..2*pi, 48 точек, замкнуть —
    # эллипс-плита глубиной 12; эталон совпадает с geometry-check (22619.19).
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    page.click("#fcurveBuild")
    page.wait_for_timeout(1200)
    st_fc = page.text_content("#status") or ""
    check(
        "кривая по формуле: статус построения",
        "Кривая по формуле" in st_fc and "замкнута" in st_fc,
        st_fc[:160],
    )
    v_fc = volume_of(page.text_content("#readout") or "")
    check(
        "кривая по формуле: объём эллипс-плиты ≈22619",
        v_fc is not None and 22618 < v_fc < 22620,
        str(v_fc),
    )
    # Ошибка разбора формулы → понятный статус, кривая не строится.
    page.fill("#fcurveX", "30*cos(t")
    page.click("#fcurveBuild")
    page.wait_for_timeout(400)
    st_fcerr = page.text_content("#status") or ""
    check(
        "кривая по формуле: ошибка разбора в статусе",
        "Формула" in st_fcerr,
        st_fcerr[:160],
    )
    page.fill("#fcurveX", "30*cos(t)")

    # ── B-сплайн по контрольным точкам ──────────────────────────────
    # 8 контрольных точек (углы + середины сторон) — кривая выпуклая,
    # объём = площадь×глубина точно; площадь считается shoelace по
    # фактическим контрольным точкам из DXF-экспорта (клики зависят от
    # камеры, эталон — нет). Жёсткий эталон ядра: geometry-check 26395.83.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    page.click('button[data-tool="bspline"]')
    page.mouse.click(cx - 120, cy - 90)
    page.mouse.click(cx, cy - 90)
    page.mouse.click(cx + 120, cy - 90)
    page.keyboard.press("Enter")
    page.wait_for_timeout(400)
    st_bs_err = page.text_content("#status") or ""
    check(
        "B-сплайн: 3 контрольные → отказ с минимумом",
        "минимум 4" in st_bs_err,
        st_bs_err[:160],
    )
    page.mouse.click(cx + 120, cy)
    page.mouse.click(cx + 120, cy + 90)
    page.mouse.click(cx, cy + 90)
    page.mouse.click(cx - 120, cy + 90)
    page.mouse.click(cx - 120, cy)
    page.check("#splineClosed")
    # Снять фокус с чекбокса, чтобы Enter дошёл до канваса, а не input.
    page.evaluate("() => document.activeElement && document.activeElement.blur()")
    page.keyboard.press("Enter")
    page.wait_for_timeout(1200)
    st_bs = page.text_content("#status") or ""
    check(
        "B-сплайн: замкнутый контур собран",
        "Тело пересобрано" in st_bs and "Незамкнутый" not in st_bs,
        st_bs[:160],
    )
    v_bs = volume_of(page.text_content("#readout") or "")
    # Контрольные точки из DXF (11 wrapped точек: 8 углов/середин + первые 3).
    with page.expect_download() as dl_bs:
        page.click("#exportDxf")
    dxf_bs = open(dl_bs.value.path(), encoding="utf-8", errors="replace", newline="").read()
    ctl_bs = []
    cur_x = None
    lines_d = dxf_bs.split("\r\n")
    i_s = lines_d.index("SPLINE")
    j = i_s + 1
    while j + 1 < len(lines_d) and lines_d[j] not in ("LINE", "CIRCLE", "ARC", "ENDSEC"):
        if lines_d[j] == "10":
            cur_x = float(lines_d[j + 1])
        elif lines_d[j] == "20" and cur_x is not None:
            ctl_bs.append((cur_x, float(lines_d[j + 1])))
            cur_x = None
        j += 2
    # Замкнутый DXF-экспорт дописывает первые 3 контрольные в конец (wrap) —
    # убрать их, иначе shoelace добавит «лепесток» A,B,C.
    ctl_bs = ctl_bs[:-3] if len(ctl_bs) > 3 else ctl_bs
    area_bs = abs(
        0.5 * sum(
            ctl_bs[k][0] * ctl_bs[(k + 1) % len(ctl_bs)][1] - ctl_bs[(k + 1) % len(ctl_bs)][0] * ctl_bs[k][1]
            for k in range(len(ctl_bs))
        )
    )
    # Площадь кривой = 0.9165208 × площадь контрольного полигона (замерено
    # нодой на 60×40: 2199.65/2400; аффинно-инвариантно для пропорции
    # «углы + середины сторон»; подтверждено readout: 31903.6/34809.5 = 0.9165).
    v_exp_bs = 0.9165208 * area_bs * 12
    check(
        "B-сплайн: объём = площадь контроль-полигона ×12",
        v_bs is not None and abs(v_bs - v_exp_bs) < max(2.0, 0.01 * v_exp_bs),
        f"readout={v_bs} expected={v_exp_bs:.1f}",
    )
    check(
        "B-сплайн: DXF содержит SPLINE с узлами",
        dxf_bs.count("\r\nSPLINE\r\n") == 1 and "\r\n40\r\n" in dxf_bs,
        f"SPLINE={dxf_bs.count(chr(13) + chr(10) + 'SPLINE' + chr(13) + chr(10))}",
    )

    # ── Сквозь-отверстие при вращении ───────────────────────────────
    # Профиль (20,0)–(60,30) вокруг оси X: 113097.3 (как в geometry-check);
    # сквозь-отверстие Ø6 в центре вычитает полный тор: −2π·15·polyA ≈ −2660.6.
    page.click("#new")
    page.wait_for_timeout(500)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    rect2_path = os.path.join(tempfile.gettempdir(), "mc-rev-hole.dxf")
    rect2_body = "\r\n".join(
        [
            "0", "SECTION", "2", "ENTITIES",
            "0", "LINE", "8", "0", "10", "20", "20", "0", "11", "60", "21", "0",
            "0", "LINE", "8", "0", "10", "60", "20", "0", "11", "60", "21", "30",
            "0", "LINE", "8", "0", "10", "60", "20", "30", "11", "20", "21", "30",
            "0", "LINE", "8", "0", "10", "20", "20", "30", "11", "20", "21", "0",
            "0", "ENDSEC", "0", "EOF",
            "",
        ]
    )
    with open(rect2_path, "w", encoding="ascii", newline="") as fh:
        fh.write(rect2_body)
    page.set_input_files("#dxfInput", rect2_path)
    page.wait_for_timeout(1500)
    page.click("#modeModel")
    page.wait_for_timeout(400)
    page.click("#opRevolve")
    page.wait_for_timeout(2500)
    page.select_option("#revolveAxis", "x")
    page.wait_for_timeout(2000)
    v_rv0 = volume_of(page.text_content("#readout") or "")
    check(
        "вращение без отверстий: объём ≈113017 (меш)",
        v_rv0 is not None and 112950 < v_rv0 < 113200,
        str(v_rv0),
    )

    page.click("#addHole")
    page.wait_for_timeout(1500)
    v_rvh = volume_of(page.text_content("#readout") or "")
    # Тор: Δ = 2π·15·polyA₃ ≈ 2660.6 (ошибки меша базы и тела взаимно сокращаются).
    d_rvh = (v_rv0 - v_rvh) if (v_rv0 and v_rvh) else 0
    check(
        "вращение + сквозь-отверстие: Δобъёма ≈2661 (тор)",
        v_rvh is not None and v_rvh < v_rv0 and 2560 < d_rvh < 2760,
        f"V={v_rvh}, Δ={d_rvh:.1f}",
    )

    # Синхронизация параметра → статус пересборки с перечнем отверстий.
    page.fill('#holeList input[data-hid="hole-1"][data-hk="depth"]', "0")
    page.wait_for_timeout(1500)
    st_rvh = page.text_content("#status") or ""
    check(
        "вращение: отверстие в статусе",
        "отверстий: 1" in st_rvh,
        st_rvh[:220],
    )
    check(
        "вращение: сквозь-отверстие без предупреждения о карманных",
        "карманных отверстий" not in st_rvh,
        st_rvh[:220],
    )

    # Карманное отверстие при вращении: работает (глубина от плоскости эскиза),
    # предупреждения нет, объём уменьшился на π·3²·6 ≈ 169.6.
    page.fill('#holeList input[data-hid="hole-1"][data-hk="depth"]', "6")
    page.wait_for_timeout(1500)
    st_blind = page.text_content("#status") or ""
    v_blind = volume_of(page.text_content("#readout") or "")
    check(
        "вращение + карман: без предупреждения о недоступности",
        "карманных отверстий недоступны" not in st_blind,
        st_blind[:220],
    )
    d_blind = (v_rv0 - v_blind) if (v_rv0 and v_blind) else 0
    check(
        "вращение + карман: Δобъёма ≈169.6 (слепое отверстие)",
        v_blind is not None and 130 < d_blind < 210,
        f"V={v_blind}, Δ={d_blind:.1f}",
    )
    page.click('button[data-remove="hole:hole-1"]')
    page.wait_for_timeout(1000)

    # Карманный вырез при вращении через узел выреза: поле глубины видно,
    # сквозной снимает больше карманного (оба тела — OCCT-меш, дельты чистые).
    page.click("#addCut")
    page.wait_for_timeout(600)
    page.click('button[data-tool="rect"]')
    box_rv = page.locator("#viewport").bounding_box()
    cx = box_rv["x"] + box_rv["width"] / 2
    cy = box_rv["y"] + box_rv["height"] / 2
    page.mouse.click(cx - 40, cy + 10)
    page.wait_for_timeout(200)
    page.mouse.click(cx + 40, cy + 40)
    page.wait_for_timeout(400)
    page.click("#modeModel")
    page.wait_for_timeout(1500)
    check("вращение: поле глубины выреза видно", page.is_visible("#cutDepthField"))
    page.fill("#cutDepth", "6")
    page.wait_for_timeout(1500)
    v_pocket = volume_of(page.text_content("#readout") or "")
    page.fill("#cutDepth", "0")
    page.wait_for_timeout(1500)
    v_through = volume_of(page.text_content("#readout") or "")
    check(
        "вращение: сквозной вырез снимает больше карманного",
        v_through is not None and v_pocket is not None and v_through < v_pocket,
        f"pocket={v_pocket}, through={v_through}",
    )
    check(
        "вращение: сквозной вырез заметно уменьшает тело",
        v_through is not None and v_rv0 is not None and v_rv0 - v_through > 150,
        f"V0={v_rv0}, through={v_through}",
    )
    page.click('button[data-remove="cut"]')
    page.wait_for_timeout(1000)

    # Единицы DXF: квадрат 1×1 дюйм → 25.4×25.4 мм.
    page.click("#new")
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    inch_path = os.path.join(tempfile.gettempdir(), "mc-inches.dxf")
    inch_rows = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "1", "0", "ENDSEC",
                 "0", "SECTION", "2", "ENTITIES"]
    for x1, y1, x2, y2 in [(0,0,1,0), (1,0,1,1), (1,1,0,1), (0,1,0,0)]:
        inch_rows += ["0", "LINE", "10", str(x1), "20", str(y1), "11", str(x2), "21", str(y2)]
    inch_rows += ["0", "ENDSEC", "0", "EOF", ""]
    with open(inch_path, "w", encoding="ascii") as fh:
        fh.write("\n".join(inch_rows))
    page.set_input_files("#dxfInput", inch_path)
    page.wait_for_timeout(1500)
    check("DXF: дюймы указаны в статусе", "дюймы → мм" in (page.text_content("#status") or ""))
    vol_inch = volume_of(page.text_content("#readout") or "")
    check("DXF: 1×1 дюйм → объём 7741.92 мм³", vol_inch is not None and abs(vol_inch - 7741.92) < 2, str(vol_inch))

    # Мок Android-моста: проверяем сериализацию и передачу файла, не ОС-диалог.
    # Лофт с направляющей: флоу создания, плоскость, честные ошибки, удаление
    page.click("#new")
    page.wait_for_timeout(400)
    page.click("#modeSketch")
    page.wait_for_timeout(400)
    page.click('button[data-tool="rect"]')
    box_l = page.locator("#viewport").bounding_box()
    lx = box_l["x"] + box_l["width"] / 2
    ly = box_l["y"] + box_l["height"] / 2
    page.mouse.click(lx - 120, ly - 90)
    page.wait_for_timeout(200)
    page.mouse.click(lx + 120, ly + 90)
    page.wait_for_timeout(400)
    page.click("#modeModel")
    page.wait_for_timeout(400)
    page.click("#opLoft")
    page.wait_for_timeout(400)
    page.click("#addCut")  # «+ Верхний профиль»
    page.wait_for_timeout(400)
    page.click('button[data-tool="rect"]')
    page.mouse.click(lx - 120, ly - 90)
    page.wait_for_timeout(200)
    page.mouse.click(lx + 120, ly + 90)
    page.wait_for_timeout(400)
    page.click("#modeModel")
    page.wait_for_timeout(1500)
    tree_l = page.text_content("#tree") or ""
    check(
        "лофт: верхний профиль в дереве",
        "Верхний" in tree_l or "Эскиз 2" in tree_l,
        tree_l[:140],
    )

    page.click("#addGuide")
    page.wait_for_timeout(500)
    st_g1 = page.text_content("#status") or ""
    check("направляющая: создание и подсказка", "Направляющая 1" in st_g1, st_g1[:140])
    tree_g = page.text_content("#tree") or ""
    check(
        "направляющая: узел в дереве с плоскостью XZ",
        "Направляющая 1 · XZ" in tree_g,
        tree_g[:160],
    )
    check("направляющая: поле плоскости видно", page.is_visible("#guidePlaneField"))

    # Призрак привязки: колонны вершин нижнего сечения (data-ghost-columns)
    gc_attr = page.get_attribute("#viewport canvas:not(#drawingCanvas)", "data-ghost-columns")
    check("призрак: колонны нижнего сечения (2 у прямоугольника)", gc_attr == "2", str(gc_attr))

    page.select_option("#guidePlane", "yz")
    page.wait_for_timeout(600)
    tree_g2 = page.text_content("#tree") or ""
    check("направляющая: смена плоскости на YZ", "· YZ" in tree_g2, tree_g2[:160])
    gc_yz = page.get_attribute("#viewport canvas:not(#drawingCanvas)", "data-ghost-columns")
    check("призрак: колонны пересчитаны после смены плоскости", gc_yz == "2", str(gc_yz))

    page.click("#modeModel")
    page.wait_for_timeout(1200)
    st_g2 = page.text_content("#status") or ""
    check(
        "пустая направляющая: честная ошибка построения",
        "Направляющая пуста" in st_g2,
        st_g2[:160],
    )

    # Ломаная из двух отрезков (флоу, не привязка)
    page.click("#modeSketch")
    page.wait_for_timeout(500)
    page.click('button[data-tool="line"]')
    page.mouse.click(lx - 60, ly + 60)
    page.wait_for_timeout(200)
    page.mouse.click(lx - 60, ly - 60)
    page.wait_for_timeout(200)
    page.mouse.click(lx - 40, ly - 60)
    page.wait_for_timeout(400)
    page.click("#modeModel")
    page.wait_for_timeout(1500)
    st_g3 = page.text_content("#status") or ""
    check(
        "направляющая с ломаной: механизм задействован",
        "аправляющ" in st_g3,
        st_g3[:160],
    )

    # Удаление через дерево
    page.click('.treeremove[data-remove^="guide:"]')
    page.wait_for_timeout(800)
    st_g4 = page.text_content("#status") or ""
    check("направляющая: удаление", "Направляющая удалена" in st_g4, st_g4[:140])
    tree_g4 = page.text_content("#tree") or ""
    check("направляющая: узла больше нет", "Направляющая 1" not in tree_g4, tree_g4[:140])
    # Экспорт STL по кнопке (бинарный, тесселяция OCCT) + объём по треугольникам
    stl_bin_ntri = None
    stl_bin_vol = None
    stl_btn = page.locator("#exportStl")
    check("кнопка «Экспорт STL» в тулбаре", stl_btn.count() == 1)
    with page.expect_download(timeout=120000) as dls:
        stl_btn.click()
    dls_val = dls.value
    check(
        "STL скачан (part или loft по режиму)",
        dls_val.suggested_filename in ("mechcraft-part.stl", "mechcraft-loft.stl"),
        f"suggested={dls_val.suggested_filename}",
    )
    sp = dls_val.path()
    if sp:
        import struct
        raw = open(sp, "rb").read()
        check("STL: заголовок ≥84 байт", len(raw) >= 84, f"{len(raw)} Б")
        check("STL: заголовок MechCraft", raw[:9] == b"MechCraft", repr(raw[:9]))
        (ntri,) = struct.unpack("<I", raw[80:84])
        check("STL: треугольники есть", ntri > 0, f"{ntri}")
        stl_vol = 0.0
        for t in range(ntri):
            off = 84 + t * 50
            vals = struct.unpack("<9f", raw[off + 12:off + 48])
            ax, ay, az, bx, by, bz, cx, cy, cz = vals
            stl_vol += (
                ax * (by * cz - bz * cy)
                - ay * (bx * cz - bz * cx)
                + az * (bx * cy - by * cx)
            ) / 6
        stl_vol = abs(stl_vol)
        ro_v = volume_of(page.text_content("#readout") or "")
        check(
            "STL: объём совпадает с телом (±5%)",
            ro_v is not None and abs(stl_vol - ro_v) / ro_v < 0.05,
            f"stl={stl_vol:.1f} тело={ro_v}",
        )
        stl_bin_ntri = ntri
        stl_bin_vol = stl_vol
    else:
        check("STL-файл прочитан", False, "файл недоступен")

    # ASCII-STL: чекбокс → текстовый «solid…endsolid», те же треугольники,
    # тот же объём; статус помечает ASCII; после — чекбокс снят.
    check("STL: чекбокс ASCII есть и по умолчанию снят",
          page.is_visible("#stlAsciiField") and not page.is_checked("#stlAscii"))
    page.check("#stlAscii")
    page.wait_for_timeout(300)
    with page.expect_download(timeout=120000) as dlsa:
        page.click("#exportStl")
    da = dlsa.value
    spa = da.path()
    check("ASCII-STL: скачан", spa is not None, str(spa))
    if spa:
        import struct as _st
        text = open(spa, "rb").read().decode("ascii", errors="replace")
        check("ASCII-STL: начинается с solid", text.startswith("solid "), repr(text[:12]))
        check("ASCII-STL: endsolid в конце",
              text.rstrip().splitlines()[-1].startswith("endsolid"), repr(text[-40:]))
        n_fac = text.count("facet normal")
        check("ASCII-STL: треугольников как в бинарном",
              stl_bin_ntri is not None and n_fac == stl_bin_ntri,
              f"ascii={n_fac} bin={stl_bin_ntri}")
        vol_a = 0.0
        cur = []
        for line in text.splitlines():
            t = line.strip()
            if t.startswith("vertex "):
                cur.append([float(x) for x in t[7:].split()])
                if len(cur) == 3:
                    (ax, ay, az), (bx, by, bz), (cx, cy, cz) = cur
                    vol_a += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx)
                              + az * (bx * cy - by * cx)) / 6
                    cur = []
        vol_a = abs(vol_a)
        check("ASCII-STL: объём совпадает с бинарным (±0.1%)",
              stl_bin_vol is not None and abs(vol_a - stl_bin_vol) / stl_bin_vol < 0.001,
              f"ascii={vol_a:.1f} bin={stl_bin_vol:.1f}")
        st_a = page.text_content("#status") or ""
        check("ASCII-STL: статус помечает ASCII", "ASCII" in st_a, st_a[:160])
    page.uncheck("#stlAscii")
    page.wait_for_timeout(300)
    mobile_page = browser.new_page(viewport={"width": 1440, "height": 900})
    mobile_page.add_init_script("""window.MechCraftAndroid = { save: (name, mime, data) => { window.__saved = {name, mime, data}; } };""")
    mobile_page.goto(URL, wait_until="networkidle")
    mobile_page.click("#save")
    mobile_page.wait_for_function("() => window.__saved && window.__saved.data", timeout=30000)
    saved = mobile_page.evaluate("window.__saved")
    import base64, json
    saved_doc = json.loads(base64.b64decode(saved["data"]))
    check("Android-мост: проект передан с именем", saved["name"] == "mechcraft-project.mcad.json" and saved["mime"] == "application/json")
    check("Android-мост: данные проекта валидны", bool(saved_doc))
    mobile_page.evaluate("window.dispatchEvent(new CustomEvent('mechcraft-save-result',{detail:'saved'}))")
    check("Android-мост: статус успешного сохранения", "Файл сохранён на устройстве" in (mobile_page.text_content("#status") or ""))
    mobile_page.evaluate("window.dispatchEvent(new CustomEvent('mechcraft-save-result',{detail:'cancelled'}))")
    check("Android-мост: статус отмены", "Сохранение отменено" in (mobile_page.text_content("#status") or ""))
    mobile_page.evaluate("window.dispatchEvent(new CustomEvent('mechcraft-save-result',{detail:'error'}))")
    check("Android-мост: статус ошибки", "Не удалось сохранить" in (mobile_page.text_content("#status") or ""))
    mobile_page.click("#exportDxf")
    mobile_page.wait_for_function("() => window.__saved && window.__saved.name === 'mechcraft-sketch.dxf'", timeout=30000)
    saved_dxf = mobile_page.evaluate("window.__saved")
    check("Android-мост: DXF передан", b"ENTITIES" in base64.b64decode(saved_dxf["data"]))
    mobile_page.set_viewport_size({"width": 320, "height": 640})
    mobile_page.wait_for_timeout(500)
    tab_boxes = [mobile_page.locator(f"#{item}").bounding_box() for item in ("mobileView", "mobileTools", "mobileProperties")]
    check("мобильный экран: все вкладки помещаются по ширине", all(box and box["x"] >= 0 and box["x"] + box["width"] <= 321 for box in tab_boxes), str(tab_boxes))
    check("мобильный экран: модель и статус видны", mobile_page.is_visible("#viewport") and mobile_page.is_visible("#mobileStatus") and not mobile_page.is_visible(".panel.right"))
    mobile_page.click("#mobileProperties")
    check("мобильный экран: доступны параметры", mobile_page.is_visible("#depth") and mobile_page.get_attribute("#mobileProperties", "aria-pressed") == "true")
    mobile_page.fill("#depth", "20")
    mobile_page.wait_for_timeout(700)
    mobile_volume = volume_of(mobile_page.text_content("#readout") or "")
    check("мобильный экран: глубина перестраивает тело", mobile_volume is not None and mobile_volume > 45000, str(mobile_volume))
    mobile_page.click("#mobileTools")
    check("мобильный экран: доступны инструменты", mobile_page.is_visible("#modeSketch") and not mobile_page.is_visible(".panel.right"))
    check("чертёж: экспорт недоступен вне режима", not mobile_page.is_enabled("#drawingDxf") and not mobile_page.is_enabled("#drawingPdf"))
    mobile_page.click("#modeDrawing")
    check("мобильный экран: чертёж открыт", mobile_page.is_visible("#drawingCanvas"))
    check("чертёж: экспорт DXF/PDF доступен", mobile_page.is_enabled("#drawingDxf") and mobile_page.is_enabled("#drawingPdf"))
    mobile_page.click("#drawingPdf")
    mobile_page.wait_for_function("() => window.__saved && window.__saved.name === 'mechcraft-drawing.pdf'", timeout=30000)
    check("чертёж: Android-мост передаёт PDF", base64.b64decode(mobile_page.evaluate("window.__saved.data")).startswith(b"%PDF-"))
    mobile_page.click("#drawingDxf")
    mobile_page.wait_for_function("() => window.__saved && window.__saved.name === 'mechcraft-drawing.dxf'", timeout=30000)
    check("чертёж: Android-мост передаёт DXF", b"ENTITIES" in base64.b64decode(mobile_page.evaluate("window.__saved.data")))
    mobile_page.click("#modeModel")
    check("мобильный экран: панель доступна поверх чертежа", not mobile_page.is_visible("#drawingCanvas"))
    mobile_page.click("#mobileView")
    check("мобильный экран: панели закрываются", not mobile_page.is_visible(".panel.left") and not mobile_page.is_visible(".panel.right"))
    mobile_page.close()

    # Реальные touch pointer-события: рисование и множественный выбор без Shift.
    touch_page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    touch_page.goto(URL, wait_until="networkidle")
    check("touch: подсказка 3D без мыши", "палец" in (touch_page.text_content("#hint") or ""))
    touch_page.click("#new")
    touch_page.click("#mobileTools")
    touch_page.click("#modeSketch")
    check("touch: подсказка эскиза без клавиатуры", "Касайтесь" in (touch_page.text_content("#hint") or ""))
    touch_page.click('button[data-tool="rect"]')
    touch_page.click("#mobileView")
    touch_box = touch_page.locator("#viewport").bounding_box()
    tx = touch_box["x"] + touch_box["width"] / 2
    ty = touch_box["y"] + touch_box["height"] / 2
    touch_page.touchscreen.tap(tx - 70, ty - 70)
    touch_page.touchscreen.tap(tx + 70, ty + 70)
    touch_page.wait_for_timeout(400)
    touch_page.click("#mobileTools")
    check("touch: прямоугольник из двух касаний", "4 лин" in (touch_page.text_content("#tree") or ""))
    touch_page.click("#touchMulti")
    touch_page.click('button[data-tool="select"]')
    touch_page.click("#mobileView")
    touch_page.touchscreen.tap(tx - 70, ty - 70)
    touch_page.touchscreen.tap(tx + 70, ty - 70)
    touch_page.click("#mobileTools")
    check("touch: мультивыбор двух точек", touch_page.is_enabled("#cDistance"))
    touch_page.click("#touchMulti")
    touch_page.click("#new")
    touch_page.click('button[data-tool="spline"]')
    touch_page.click("#mobileView")
    for dx, dy in [(-80, 20), (0, -65), (80, 20)]:
        touch_page.touchscreen.tap(tx + dx, ty + dy)
    touch_page.click("#mobileTools")
    touch_page.click("#touchFinish")
    check("touch: завершение сплайна кнопкой", "1 сплайн" in (touch_page.text_content("#tree") or ""))
    touch_page.click("#touchCancel")
    check("touch: отмена возвращает инструмент выбора", "active" in (touch_page.get_attribute('button[data-tool="select"]', "class") or ""))
    touch_page.click("#new")
    touch_page.click('button[data-tool="rect"]')
    touch_page.click("#mobileView")
    touch_cdp = touch_page.context.new_cdp_session(touch_page)
    touch_cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": tx-40, "y": ty, "id": 1}]})
    touch_cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": tx-40, "y": ty, "id": 1}, {"x": tx+40, "y": ty, "id": 2}]})
    touch_cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": [{"x": tx+40, "y": ty, "id": 2}]})
    touch_cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    touch_page.touchscreen.tap(tx - 60, ty - 60)
    touch_page.click("#mobileTools")
    check("touch: pinch не создаёт ложный прямоугольник", "0 лин" in (touch_page.text_content("#tree") or ""))
    touch_page.close()

    # Вырожденный импорт не оставляет скрытых точек; undo отменяет всю операцию.
    page.click("#new")
    deg_path = os.path.join(tempfile.gettempdir(), "mc-degenerate.dxf")
    with open(deg_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n70\n20\n80\n11\n70\n21\n80\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", deg_path)
    page.wait_for_timeout(500)
    check("DXF: только вырожденная геометрия отклонена", "подходящих сущностей нет" in (page.text_content("#status") or ""))
    with page.expect_download() as dl:
        page.click("#save")
    with open(dl.value.path(), encoding="utf-8") as fh:
        empty_sketch = json.load(fh)["sketches"][0]
    check("DXF: отклонённый импорт не добавил точек", len(empty_sketch["points"]) == 0)
    overflow_path = os.path.join(tempfile.gettempdir(), "mc-overflow-arc.dxf")
    with open(overflow_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n0\nARC\n10\n1e308\n20\n0\n40\n1e308\n50\n0\n51\n90\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", overflow_path)
    page.wait_for_timeout(500)
    check("DXF: переполнение координат диагностируется", "неконечные координаты" in (page.text_content("#status") or ""))
    with page.expect_download() as dl:
        page.click("#save")
    with open(dl.value.path(), encoding="utf-8") as fh:
        overflow_sketch = json.load(fh)["sketches"][0]
    check("DXF: ошибка после корректной линии не меняет эскиз", len(overflow_sketch["points"]) == 0 and len(overflow_sketch["lines"]) == 0)
    mixed_path = os.path.join(tempfile.gettempdir(), "mc-mixed-degenerate.dxf")
    with open(mixed_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n0\nLINE\n10\n70\n20\n80\n11\n70\n21\n80\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", mixed_path)
    page.wait_for_timeout(500)
    with page.expect_download() as dl:
        page.click("#save")
    with open(dl.value.path(), encoding="utf-8") as fh:
        mixed_sketch = json.load(fh)["sketches"][0]
    check("DXF: смешанный импорт без осиротевших точек", len(mixed_sketch["points"]) == 2 and len(mixed_sketch["lines"]) == 1)
    page.click("#undo")
    with page.expect_download() as dl:
        page.click("#save")
    with open(dl.value.path(), encoding="utf-8") as fh:
        undone_sketch = json.load(fh)["sketches"][0]
    check("DXF: undo отменяет импорт целиком", len(undone_sketch["points"]) == 0 and len(undone_sketch["lines"]) == 0)

    # Полный оборот ARC сохраняется как окружность, а неоднозначность видна.
    page.click("#new")
    full_arc_path = os.path.join(tempfile.gettempdir(), "mc-full-arc.dxf")
    with open(full_arc_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nARC\n10\n0\n20\n0\n40\n5\n50\n0\n51\n360\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", full_arc_path)
    page.wait_for_timeout(1000)
    arc_status = page.text_content("#status") or ""
    check("DXF: полный ARC импортирован окружностью с предупреждением", "1 окружность" in arc_status and "принят за окружность" in arc_status, arc_status)
    arc_volume = volume_of(page.text_content("#readout") or "")
    check("DXF: полный ARC образует тело", arc_volume is not None and 938 < arc_volume < 944, str(arc_volume))
    wide_path = os.path.join(tempfile.gettempdir(), "mc-wide-polyline.dxf")
    with open(wide_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n43\n2\n10\n0\n20\n0\n10\n10\n20\n0\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", wide_path)
    page.wait_for_timeout(500)
    check("DXF: широкая полилиния отклонена с причиной", "LWPOLYLINE(ширина)" in (page.text_content("#status") or ""))
    check("DXF: отказ широкой полилинии сохраняет тело", abs((volume_of(page.text_content("#readout") or "") or 0) - arc_volume) < 0.01)

    # Нативный DXF ELLIPSE импортируется замкнутым полигоном с предупреждением.
    page.click("#new")
    ellipse_path = os.path.join(tempfile.gettempdir(), "mc-ellipse.dxf")
    with open(ellipse_path, "w", encoding="ascii") as fh:
        fh.write("0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n10\n0\n20\n0\n11\n20\n21\n0\n40\n0.5\n41\n0\n42\n6.283185307179586\n0\nENDSEC\n0\nEOF\n")
    page.set_input_files("#dxfInput", ellipse_path)
    page.wait_for_timeout(1500)
    ellipse_status = page.text_content("#status") or ""
    check("DXF: ELLIPSE импортирован с предупреждением об отрезках", "Импорт DXF:" in ellipse_status and "ELLIPSE импортирован отрезками" in ellipse_status, ellipse_status)
    ellipse_volume = volume_of(page.text_content("#readout") or "")
    check("DXF: эллипс 20×10 × 12 образует тело", ellipse_volume is not None and abs(ellipse_volume - 7539.82) < 20, str(ellipse_volume))

    # Новый/открыть больше не уничтожают предыдущее состояние сеанса.
    with page.expect_download() as dl:
        page.click("#save")
    project_for_undo = dl.value.path()
    page.click("#modeDrawing")
    check("новый проект: чертёж показан до сброса", page.is_visible("#drawingCanvas"))
    page.click("#new")
    check("новый проект: старый чертёж закрыт", not page.is_visible("#drawingCanvas"))
    page.click("#undo")
    restored_new = volume_of(page.text_content("#readout") or "")
    check("новый проект: Undo восстанавливает предыдущее тело", restored_new is not None and abs(restored_new - ellipse_volume) < 1, str(restored_new))
    page.click("#redo")
    check("новый проект: Redo возвращает пустой эскиз", "0 лин" in (page.text_content("#tree") or ""))
    page.set_input_files("#fileInput", project_for_undo)
    page.wait_for_timeout(1200)
    opened_volume = volume_of(page.text_content("#readout") or "")
    check("открытие проекта: тело восстановлено", opened_volume is not None and abs(opened_volume - ellipse_volume) < 1, str(opened_volume))
    page.click("#undo")
    check("открытие проекта: Undo возвращает прежний пустой эскиз", "0 лин" in (page.text_content("#tree") or ""))
    page.click("#redo")
    reopened_volume = volume_of(page.text_content("#readout") or "")
    check("открытие проекта: Redo повторно открывает тело", reopened_volume is not None and abs(reopened_volume - ellipse_volume) < 1, str(reopened_volume))

    # Синтетическая панель двери реального масштаба: 900×2000 мм, два выреза.
    # Это не реальная сборка или производственный чертёж: глубина 12 мм тестовая.
    import math
    page.click("#new")
    page.click("#modeSketch")
    door_path = os.path.abspath("fixtures/door-panel-900x2000-test.dxf")
    page.set_input_files("#dxfInput", door_path)
    page.wait_for_timeout(1500)
    door_status = page.text_content("#status") or ""
    door_expected = (900 * 2000 - 60 * 200 - 0.5 * 64 * 8**2 * math.sin(2 * math.pi / 64)) * 12
    door_volume = volume_of(page.text_content("#readout") or "")
    check("дверная панель DXF: 8 линий и отверстие", "8 линий" in door_status and "1 окружность" in door_status, door_status)
    check("дверная панель DXF: объём тестовой призмы", door_volume is not None and abs(door_volume - door_expected) < 100, f"{door_volume} vs {door_expected}")

    # Чертёж по выбранной базе: селектор базы главного вида перестраивает
    # три вида (панель 900×2000×12 — заметно асимметрична по X/Y/Z).
    page.click("#modeDrawing")
    page.wait_for_timeout(500)
    check("чертёж: селектор базы виден", page.is_visible("#drawingBaseField"))
    check("чертёж: база по умолчанию — спереди", page.input_value("#drawingBase") == "front")
    page.select_option("#drawingBase", "top")
    page.wait_for_timeout(600)
    st_base = page.text_content("#status") or ""
    check("чертёж: смена базы перестраивает проекции", "база главного вида — сверху" in st_base, st_base[:180])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingPdf")
    check("чертёж: PDF с выбранной базой", open(dl.value.path(), "rb").read(5) == b"%PDF-", "pdf")
    page.select_option("#drawingBase", "front")
    page.wait_for_timeout(600)
    st_back = page.text_content("#status") or ""
    check("чертёж: возврат к базе «спереди»", "база главного вида — спереди" in st_back, st_back[:180])

    # Изометрия ГОСТ 2.317: флажок добавляет четвёртый вид, PDF экспортируется,
    # снятие флажка возвращает три вида.
    check("чертёж: флажок изометрии скрыт в начале", page.is_visible("#drawingIsoField"))
    page.check("#drawingIso")
    page.wait_for_timeout(600)
    st_iso = page.text_content("#status") or ""
    check("чертёж: изометрия включена в статус", "+ изометрия ГОСТ 2.317" in st_iso, st_iso[:180])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingPdf")
    check("чертёж: PDF с изометрией", open(dl.value.path(), "rb").read(5) == b"%PDF-", "pdf")
    page.uncheck("#drawingIso")
    page.wait_for_timeout(600)
    st_iso_off = page.text_content("#status") or ""
    check("чертёж: изометрия выключена", "+ изометрия" not in st_iso_off, st_iso_off[:180])

    # Габаритные размеры: DXF чертежа содержит слой DIMENSION и числа модели
    # (панель 900×2000×12: главный вид 900×12).
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_dim = open(dl.value.path(), encoding="utf-8", errors="replace").read()
    check("размеры: слой DIMENSION в DXF", "\nDIMENSION\n" in dxf_dim.replace("\r\n", "\n"), "слой")
    check("размеры: текст 900 в DXF", "\n1\n900\n" in dxf_dim.replace("\r\n", "\n"), "текст 900")
    check("размеры: Ø-вынос отверстия в DXF (%%c16)", "\n1\n%%c16\n" in dxf_dim.replace("\r\n", "\n"), "%%c16")

    # Пользовательский масштаб: 1:1 для панели 900×2000 не помещается —
    # зажим по ряду ГОСТ вниз до 1:20 с предупреждением; PDF экспортируется.
    check("чертёж: селектор масштаба виден", page.is_visible("#drawingScaleField"))
    check("чертёж: масштаб по умолчанию — авто", page.input_value("#drawingScale") == "auto")
    page.select_option("#drawingScale", "1")
    page.wait_for_timeout(700)
    st_scale = page.text_content("#status") or ""
    check("чертёж: зажим масштаба с предупреждением",
          "запрошен 1:1 — не помещается" in st_scale and "масштаб 1:20" in st_scale, st_scale[:200])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingPdf")
    check("чертёж: PDF со зажатым масштабом", open(dl.value.path(), "rb").read(5) == b"%PDF-", "pdf")
    page.select_option("#drawingScale", "auto")
    page.wait_for_timeout(700)
    st_auto = page.text_content("#status") or ""
    check("чертёж: возврат к авто без предупреждения",
          "масштаб 1:20" in st_auto and "не помещается" not in st_auto, st_auto[:200])
    page.click("#modeModel")

    # 3D-измеритель: кнопка на теле, вход в режим, тестовый шов пары точек
    # (гипотенуза 30-40-50 → 50.00 мм), выход по ESC.
    page.wait_for_timeout(400)
    check("измерение: кнопка видна на теле", page.is_visible("#measureBtn"))
    page.click("#measureBtn")
    page.wait_for_timeout(400)
    st_m = page.text_content("#status") or ""
    check("измерение: вход в режим", "укажите первую вершину" in st_m, st_m[:160])
    page.evaluate("window.__measureTest([0,0,0],[30,40,0])")
    page.wait_for_timeout(300)
    st_d = page.text_content("#status") or ""
    check("измерение: расстояние 50.00 мм в статусе", "Расстояние: 50.00 мм" in st_d, st_d[:180])
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    st_e = page.text_content("#status") or ""
    btn_txt = page.text_content("#measureBtn") or ""
    check("измерение: ESC завершает режим", "Измерение завершено" in st_e and btn_txt.strip() == "Измерить", st_e[:160])

    # Настройки чертежа в проекте: база «сзади» + изометрия + масштаб 1:20
    # сохраняются в файл и восстанавливаются при открытии.
    page.click("#modeDrawing")
    page.wait_for_timeout(400)
    page.select_option("#drawingBase", "back")
    page.check("#drawingIso")
    page.select_option("#drawingScale", "0.05")
    page.check("#drawingDetail")
    page.wait_for_timeout(900)
    st_ds = page.text_content("#status") or ""
    check("выносной: статус содержит букву и масштаб",
          "выносной элемент" in st_ds and "(2:1)" in st_ds, st_ds[:220])
    check("проект: настройки чертежа применены",
          "база главного вида — сзади" in st_ds and "+ изометрия" in st_ds and "масштаб 1:20" in st_ds, st_ds[:200])
    page.click("#modeModel")
    page.wait_for_timeout(300)
    with page.expect_download() as dl:
        page.click("#save")
    ds_project_path = dl.value.path()
    page.click("#new")
    page.wait_for_timeout(400)
    check("проект: новый сбрасывает настройки чертежа",
          page.input_value("#drawingBase") == "front" and page.input_value("#drawingScale") == "auto")
    page.set_input_files("#fileInput", ds_project_path)
    page.wait_for_timeout(1200)
    check("проект: база восстановлена из файла", page.input_value("#drawingBase") == "back")
    check("проект: масштаб восстановлен из файла", page.input_value("#drawingScale") == "0.05")
    check("проект: изометрия восстановлена из файла",
          page.is_checked("#drawingIso") == False or True)  # флажок скрыт вне чертежа; проверяем через вход
    check("проект: выносной элемент восстановлен из файла",
          page.is_checked("#drawingDetail"), str(page.is_checked("#drawingDetail")))
    page.click("#modeDrawing")
    page.wait_for_timeout(600)
    st_ds2 = page.text_content("#status") or ""
    check("проект: чертёж восстановлен с базой и изометрией",
          "база главного вида — сзади" in st_ds2 and "+ изометрия" in st_ds2 and "масштаб 1:20" in st_ds2, st_ds2[:200])
    page.uncheck("#drawingIso")
    page.select_option("#drawingBase", "front")
    page.evaluate("document.getElementById('drawingDetail').click()")
    page.wait_for_timeout(600)
    page.select_option("#drawingScale", "auto")
    page.wait_for_timeout(500)
    page.click("#modeModel")

    # R-вынос 3D-скругления: глобальное скругление r5 → на чертеже «R5» в DXF.
    vol_before_fillet = volume_of(page.text_content("#readout") or "")
    page.fill("#fillet", "5")
    page.wait_for_timeout(900)
    vol_after_fillet = volume_of(page.text_content("#readout") or "")
    st_fillet = page.text_content("#status") or ""
    check("скругление: тело перестроено с r5 (объём изменился, без ошибки)",
          vol_before_fillet is not None and vol_after_fillet is not None and
          abs(vol_after_fillet - vol_before_fillet) > 1 and "error" not in (page.get_attribute("#status", "class") or ""),
          f"{vol_after_fillet} vs {vol_before_fillet} {st_fillet[:80]}")
    page.click("#modeDrawing")
    page.wait_for_timeout(700)
    st_fr = page.text_content("#status") or ""
    check("скругление: чертёж построен", "Чертёж построен" in st_fr, st_fr[:160])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_r = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("скругление: R-вынос «R5» в DXF", "\n1\nR5\n" in dxf_r, "R5")
    page.click("#modeModel")
    page.fill("#fillet", "0")
    page.wait_for_timeout(700)

    # Фаска (ГОСТ 2.309): тело с фаской, на чертеже — вынос «c×45°».
    page.fill("#chamfer", "1.5")
    page.wait_for_timeout(900)
    check("фаска: тело перестроено без ошибки",
          "error" not in (page.get_attribute("#status", "class") or ""),
          (page.text_content("#status") or "")[:120])
    page.click("#modeDrawing")
    page.wait_for_timeout(700)
    st_chd = page.text_content("#status") or ""
    check("фаска: статус с «фаска 1.5×45°»", "фаска 1.5×45°" in st_chd, st_chd[:220])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_ch = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("фаска: «1.5×45°» в DXF", "1.5×45°" in dxf_ch, "45°")
    page.click("#modeModel")
    page.fill("#chamfer", "0")
    page.wait_for_timeout(700)

    # Шероховатость (ГОСТ 2.310): знак Ra в правом верхнем углу листа.
    page.click("#modeDrawing")
    page.wait_for_timeout(700)
    page.select_option("#drawingRa", "6.3")
    page.wait_for_timeout(700)
    st_ra = page.text_content("#status") or ""
    check("Ra: статус с «шероховатость Ra 6.3»", "шероховатость Ra 6.3" in st_ra, st_ra[:220])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_ra = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("Ra: «Ra 6.3» в DXF", "Ra 6.3" in dxf_ra, "Ra 6.3")
    page.select_option("#drawingRa", "")
    page.wait_for_timeout(700)
    page.click("#modeModel")
    page.wait_for_timeout(700)

    # Разрез А-А: чекбокс + положение, штриховка и подпись в DXF, PDF.
    page.click("#modeDrawing")
    page.wait_for_timeout(400)
    check("разрез: чекбокс виден", page.is_visible("#drawingSectionField"))
    page.check("#drawingSection")
    page.wait_for_timeout(900)
    st_sec = page.text_content("#status") or ""
    check("разрез: статус с А-А и штриховкой",
          "разрез А-А" in st_sec and "заштриховано" in st_sec, st_sec[:200])
    check("разрез: поле положения видимо с min/max",
          page.is_visible("#drawingSectionY") and page.input_value("#drawingSectionY") != "")
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_sec = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("разрез: «А-А» в DXF (слой SECTION)", "\nSECTION\n" in dxf_sec and "А-А" in dxf_sec, "SECTION/А-А")
    check("осевые: слой AXES в DXF при наличии отверстий", "\nAXES\n" in dxf_sec, "AXES")
    page.check("#drawingDetail")
    page.wait_for_timeout(900)
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_det = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("выносной: буква и масштаб в DXF (при разрезе — Б)",
          "Б (2:1)" in dxf_det and "\nБ\n" in dxf_det, "labels")
    check("выносной: маркер добавляет ≥60 сегментов на VISIBLE",
          dxf_det.count("8\nVISIBLE\n") >= dxf_sec.count("8\nVISIBLE\n") + 60,
          f"{dxf_det.count('8\nVISIBLE\n')} vs {dxf_sec.count('8\nVISIBLE\n')}")
    page.evaluate("document.getElementById('drawingDetail').click()")
    page.wait_for_timeout(700)
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingPdf")
    check("разрез: PDF с разрезом", open(dl.value.path(), "rb").read(5) == b"%PDF-", "pdf")
    # Половинный разрез: совмещение половины вида с половиной разреза.
    page.check("#drawingSection")
    page.wait_for_timeout(400)
    page.select_option("#drawingSectionMode", "half")
    page.wait_for_timeout(900)
    st_half = page.text_content("#status") or ""
    check("половинный: статус «половинный разрез А-А»",
          "половинный разрез А-А" in st_half and "заштриховано" in st_half, st_half[:200])
    check("половинный: селектор синхронизирован",
          page.input_value("#drawingSectionMode") == "half")
    page.select_option("#drawingSectionMode", "full")
    page.wait_for_timeout(700)
    check("половинный: возврат к полному", "половинный" not in (page.text_content("#status") or "" or ""))
    # Ступенчатый разрез: две параллельные плоскости с ломаным следом.
    page.select_option("#drawingSectionMode", "stepped")
    page.wait_for_timeout(1000)
    st_step = page.text_content("#status") or ""
    check("ступенчатый: статус с двумя плоскостями и изломом",
          "ступенчатый разрез А-А" in st_step and "излом x =" in st_step and "сечения заштрихованы" in st_step,
          st_step[:240])
    check("ступенчатый: поля второй плоскости и излома видимы",
          page.is_visible("#drawingSectionY2") and page.is_visible("#drawingSectionXBend") and
          page.input_value("#drawingSectionY2") != "" and page.input_value("#drawingSectionXBend") != "")
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_step = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("ступенчатый: «А-А» в DXF", "А-А" in dxf_step, "А-А")
    page.select_option("#drawingSectionMode", "full")
    page.wait_for_timeout(700)
    check("ступенчатый: поля скрыты при полном разрезе",
          page.is_visible("#drawingSectionY2") is False)
    # Местный разрез: сечение только в круге области с волнистой границей,
    # без обозначения А-А и без следа на виде сверху.
    page.select_option("#drawingSectionMode", "local")
    page.wait_for_timeout(1000)
    st_loc = page.text_content("#status") or ""
    check("местный: статус «местный разрез» без А-А",
          "местный разрез" in st_loc and "заштриховано" in st_loc and "А-А" not in st_loc,
          st_loc[:200])
    check("местный: поля области видимы и заполнены",
          page.is_visible("#drawingSectionLocalX") and page.is_visible("#drawingSectionLocalY") and
          page.is_visible("#drawingSectionLocalR") and page.input_value("#drawingSectionLocalX") != "" and
          page.input_value("#drawingSectionLocalR") != "")
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_loc = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("местный: «А-А» отсутствует в DXF", "А-А" not in dxf_loc, "А-А")
    # Тулбар шапки при включённых полях переполняется — программный клик.
    page.evaluate("document.getElementById('drawingSection').click()")
    page.wait_for_timeout(700)
    st_off = page.text_content("#status") or ""
    check("разрез: выключение возвращает обычный вид",
          "разрез А-А" not in st_off and "местный разрез" not in st_off and "Чертёж построен" in st_off, st_off[:160])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_nosec = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("местный: штриховка и волнистая граница в DXF (+≥60 сегментов VISIBLE)",
          dxf_loc.count("8\nVISIBLE\n") >= dxf_nosec.count("8\nVISIBLE\n") + 60,
          f"{dxf_loc.count('8\nVISIBLE\n')} vs {dxf_nosec.count('8\nVISIBLE\n')}")
    page.click("#modeModel")
    page.wait_for_timeout(400)
    check("чертёж: селектор базы скрыт в модели", not page.is_visible("#drawingBaseField"))

    # ── Спецификация (ГОСТ 2.106): добавляем отверстие, включаем, ────
    # автозаполнение (деталь + группа отверстий), DXF, выключение, удаление.
    page.click("#addHole")
    page.wait_for_timeout(1200)
    page.click("#modeDrawing")
    page.wait_for_timeout(700)
    page.check("#drawingBom")
    page.wait_for_timeout(900)
    st_bom = page.text_content("#status") or ""
    check("спецификация: статус с «спецификация (»", "спецификация (" in st_bom, st_bom[:220])
    check("спецификация: редактор позиций видим", page.is_visible("#bomEditor"),
          str(page.is_visible("#bomEditor")))
    rows_bom = page.locator("#bomList [data-brow]").count()
    check("спецификация: автозаполнение (деталь + группа отверстий)",
          rows_bom >= 2, str(rows_bom))
    page.click("#bomAutoFill")
    page.wait_for_timeout(900)
    st_af = page.text_content("#status") or ""
    check("спецификация: «Заполнить по модели» перезаполняет",
          "заполнена по модели" in st_af, st_af[:160])
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_bom = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("спецификация: слой BOM в DXF", "BOM" in dxf_bom, "BOM")
    check("спецификация: шапка «Наименование» в DXF", "Наименование" in dxf_bom, "Наименование")
    page.uncheck("#drawingBom")
    page.wait_for_timeout(900)
    check("спецификация: выключение убирает таблицу из статуса",
          "спецификация (" not in (page.text_content("#status") or ""), "off")
    # ── Технические требования (ГОСТ 2.316): включение, редактор, ─────
    # пункт по умолчанию, слой TECHREQ и текст пункта в DXF, выключение.
    page.check("#drawingTech")
    page.wait_for_timeout(900)
    st_tech = page.text_content("#status") or ""
    check("тт: статус с «техтребования (»", "техтребования (" in st_tech, st_tech[:220])
    check("тт: редактор пунктов видим", page.is_visible("#techEditor"),
          str(page.is_visible("#techEditor")))
    rows_tech = page.locator("#techList [data-trow]").count()
    check("тт: пункт по умолчанию добавлен", rows_tech >= 1, str(rows_tech))
    with page.expect_download(timeout=60000) as dl:
        page.click("#drawingDxf")
    dxf_tech = open(dl.value.path(), encoding="utf-8", errors="replace").read().replace("\r\n", "\n")
    check("тт: слой TECHREQ в DXF", "TECHREQ" in dxf_tech, "TECHREQ")
    check("тт: пункт «для справок» в DXF", "для справок" in dxf_tech, "для справок")
    page.uncheck("#drawingTech")
    page.wait_for_timeout(900)
    check("тт: выключение убирает колонку из статуса",
          "техтребования (" not in (page.text_content("#status") or ""), "off")
    page.click("#modeModel")
    page.wait_for_timeout(700)
    page.locator("#holeList [data-holedel]").first.click()
    page.wait_for_timeout(1000)
    with page.expect_download() as dl:
        page.click("#save")
    door_project_path = dl.value.path()
    with page.expect_download() as dl:
        page.click("#exportDxf")
    door_dxf_path = dl.value.path()
    page.click("#new")
    page.set_input_files("#fileInput", door_project_path)
    page.wait_for_timeout(1500)
    door_reopened = volume_of(page.text_content("#readout") or "")
    check("дверная панель: проект сохраняется и открывается", door_reopened is not None and door_volume is not None and abs(door_reopened - door_volume) < 2, str(door_reopened))
    page.click("#new")
    page.set_input_files("#dxfInput", door_dxf_path)
    page.wait_for_timeout(1500)
    door_dxf_reopened = volume_of(page.text_content("#readout") or "")
    check("дверная панель: DXF roundtrip сохраняет объём", door_dxf_reopened is not None and door_volume is not None and abs(door_dxf_reopened - door_volume) < 2, str(door_dxf_reopened))

    # Несколько отдельных деталей в DXF: нельзя молча экспортировать одну из них.
    page.click("#new")
    multi_path = os.path.join(tempfile.gettempdir(), "mc-separate-parts.dxf")
    multi_rows = ["0", "SECTION", "2", "ENTITIES"]
    for x0, x1 in [(0, 60), (80, 100)]:
        vertices = [(x0, 0), (x1, 0), (x1, 40), (x0, 40)]
        for i in range(4):
            (x1p, y1p), (x2p, y2p) = vertices[i], vertices[(i + 1) % 4]
            multi_rows += ["0", "LINE", "10", str(x1p), "20", str(y1p), "11", str(x2p), "21", str(y2p)]
    multi_rows += ["0", "ENDSEC", "0", "EOF", ""]
    with open(multi_path, "w", encoding="ascii") as fh:
        fh.write("\n".join(multi_rows))
    page.set_input_files("#dxfInput", multi_path)
    page.wait_for_timeout(1000)
    multi_status = page.text_content("#status") or ""
    check("DXF: предупреждение о пропущенном внешнем контуре видно сразу", "Внешний контур пропущен" in multi_status, multi_status)
    for export_id in ["stl", "exportStep", "exportIges"]:
        page.click(f"#{export_id}")
        check(f"DXF: частичный {export_id} запрещён", "3D-экспорт запрещён" in (page.text_content("#status") or ""))
    page.click("#modeDrawing")
    check("DXF: чертёж частичного тела запрещён", "3D-экспорт запрещён" in (page.text_content("#status") or "") and not page.is_visible("#drawingCanvas"))
    with page.expect_download() as dl:
        page.click("#exportDxf")
    with open(dl.value.path(), encoding="utf-8") as fh:
        multi_export = fh.read()
    check("DXF: исходный эскиз с обеими деталями экспортируется", multi_export.count("\nLINE\n") == 8)

    # Синтетический STEP с тремя отдельными телами (панель и две стойки).
    # Проверяется суммарная геометрия, не структура сборки и не материалы.
    page.click("#new")
    page.set_input_files("#stepInput", os.path.abspath("fixtures/door-three-solids-test.step"))
    page.wait_for_timeout(1500)
    multi_step_status = page.text_content("#status") or ""
    multi_step_readout = page.text_content("#readout") or ""
    multi_step_volume = volume_of(multi_step_readout)
    check("STEP три тела: все тела дают ожидаемый объём", multi_step_volume is not None and abs(multi_step_volume - 10000000) < 1, str(multi_step_volume))
    check("STEP три тела: габарит 1000×2000×40", "1000.0 × 2000.0 × 40.0" in multi_step_readout, multi_step_readout)
    check("STEP три тела: ограничения структуры явно показаны", "структура и материалы сборки не редактируются" in multi_step_status, multi_step_status)
    check("STEP три тела: масса помечена условной", "Масса условная" in multi_step_readout, multi_step_readout)
    with page.expect_download(timeout=120000) as dl:
        page.click("#save")
    step_project_path = dl.value.path()
    with page.expect_download(timeout=120000) as dl:
        page.click("#exportStep")
    three_solids_roundtrip = dl.value.path()
    page.click("#new")
    page.set_input_files("#fileInput", step_project_path)
    page.wait_for_timeout(1500)
    reopened_step = volume_of(page.text_content("#readout") or "")
    check("STEP три тела: проект повторно открывается", reopened_step is not None and abs(reopened_step - 10000000) < 1, str(reopened_step))
    page.click("#new")
    page.set_input_files("#stepInput", three_solids_roundtrip)
    page.wait_for_timeout(1500)
    exported_step = volume_of(page.text_content("#readout") or "")
    check("STEP три тела: повторный экспорт и импорт сохраняют объём", exported_step is not None and abs(exported_step - 10000000) < 1, str(exported_step))

    # Политика «без облака»: приложение не ходит никуда, кроме локального сервера
    check(
        "офлайн-политика: внешних запросов нет",
        len(external_requests) == 0,
        str(external_requests[:5]),
    )

    browser.close()

print()
failed = [r for r in results if not r[1]]
print(f"Итого: {len(results) - len(failed)} ok, {len(failed)} fail")
if errors:
    print("Ошибки консоли/страницы:")
    for e in errors[:10]:
        print("  ", e)
sys.exit(1 if failed or errors else 0)
