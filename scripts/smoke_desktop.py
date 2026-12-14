"""Проверка упакованного Linux-приложения; для CI нужен Xvfb и Playwright."""
import os
import re
import socket
import subprocess
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

executable = Path('release/linux-unpacked/mechcraft-cad').resolve()
assert executable.is_file(), f'Нет исполняемого файла: {executable}'
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
env = os.environ.copy()
env.pop('NODE_OPTIONS', None)
process = subprocess.Popen([str(executable), '--no-sandbox', f'--remote-debugging-port={port}'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
            page.wait_for_function("document.querySelector('#readout').textContent.includes('27445')", timeout=30000)
        except Exception:
            print('Ошибка запуска, URL:', page.url, 'console:', errors, flush=True)
            raise
        assert page.url == 'mechcraft://app/'
        assert page.title() == 'MechCraft CAD'
        before = float(re.search(r'Объём:\s*([\d.]+)', page.locator('#readout').inner_text()).group(1))
        page.locator('#fillet').fill('2')
        page.wait_for_function("document.querySelector('#status').textContent.includes('скругление r2')", timeout=30000)
        after = float(re.search(r'Объём:\s*([\d.]+)', page.locator('#readout').inner_text()).group(1))
        assert after < before, (before, after)
        blocked = page.evaluate("""async () => { try { await fetch('https://example.invalid/'); return false; } catch { return true; } }""")
        assert blocked, 'Внешний запрос не заблокирован'
        print('Desktop smoke: локальная загрузка, OCCT и блокировка сети — ok')
        browser.close()
finally:
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
