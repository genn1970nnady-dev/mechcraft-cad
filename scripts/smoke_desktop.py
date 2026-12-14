"""Проверка упакованного Linux-приложения; для CI нужен Xvfb и Playwright."""
import os
import re
import socket
import subprocess
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

executable = Path('release/linux-unpacked/mechcraft-cad').resolve()
assert executable.is_file(), f'Нет исполняемого файла: {executable}'
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
env = os.environ.copy()
env.pop('NODE_OPTIONS', None)
process = subprocess.Popen([str(executable), '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', f'--remote-debugging-port={port}'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    endpoint = f'http://127.0.0.1:{port}'
    for _ in range(120):
        if process.poll() is not None:
            raise RuntimeError(f'Приложение завершилось: {process.returncode}')
        try:
            with urllib.request.urlopen(endpoint + '/json/version', timeout=1):
                break
        except Exception:
            time.sleep(.5)
    else:
        raise RuntimeError('DevTools не запустился')
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(endpoint)
        page = browser.contexts[0].pages[0]
        errors = []
        page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.reload(wait_until='domcontentloaded')
        try:
            page.wait_for_selector('#readout', state='attached', timeout=15000)
            expect(page.locator('#readout')).to_contain_text('27445', timeout=30000)
        except Exception:
            print('Ошибка запуска, URL:', page.url, 'console:', errors, flush=True)
            raise
        assert page.url == 'mechcraft://app/'
        assert page.title() == 'MechCraft CAD'
        before = float(re.search(r'Объём:\s*([\d.]+)', page.locator('#readout').text_content()).group(1))
        page.locator('#fillet').fill('2')
        expect(page.locator('#status')).to_contain_text('скругление r2', timeout=30000)
        after = float(re.search(r'Объём:\s*([\d.]+)', page.locator('#readout').text_content()).group(1))
        assert after < before, (before, after)
        # Временно обходим CSP только в тесте, чтобы проверить именно сетевой фильтр Electron.
        cdp = page.context.new_cdp_session(page)
        cdp.send('Page.setBypassCSP', {'enabled': True})
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen(1)
            listener.settimeout(0.3)
            external = f'http://127.0.0.1:{listener.getsockname()[1]}/'
            blocked = page.evaluate("""async url => {
              try { await fetch(url, {mode: 'no-cors', signal: AbortSignal.timeout(2000)}); return false; }
              catch { return true; }
            }""", external)
            assert blocked, 'Внешний запрос не заблокирован'
            try:
                connection, _ = listener.accept()
            except TimeoutError:
                pass
            else:
                connection.close()
                raise AssertionError('Сетевой запрос дошёл до сервера')
        forbidden = page.evaluate("""async () => (await fetch('mechcraft://app/%2e%2e%2fpackage.json')).status""")
        assert forbidden == 404, f'Обход пути: HTTP {forbidden}'
        print('Desktop smoke: локальная загрузка, OCCT, запрет сети и обхода пути — ok')
        browser.close()
finally:
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
