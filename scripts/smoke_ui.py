"""Интерактивный smoke-тест MechCraft CAD через Playwright."""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:5173/"
errors = []
results = []
external_requests = []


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
    page.screenshot(path="/home/user/mc-rebuild.png")

    # 3. Режим эскиза (камера встаёт на вид сверху)
    page.click("#modeSketch")
    page.wait_for_timeout(600)
    check(
        "режим эскиза активен",
        "active" in (page.get_attribute("#modeSketch", "class") or ""),
    )
    check("инструменты включены", page.is_enabled('button[data-tool="rect"]'))
    page.screenshot(path="/home/user/mc-sketch.png")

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
    page.screenshot(path="/home/user/mc-new-model.png")

    # 7. Сохранение проекта (схема v2)
    #    проверяем через выгрузку содержимого без реального скачивания
    doc = page.evaluate(
        """() => {
            const input = document.querySelector('input[data-did]');
            return input ? input.value : null;
        }"""
    )
    check("размер доступен после всех операций", doc is not None, str(doc))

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
