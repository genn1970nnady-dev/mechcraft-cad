> Примечание: целевая (аспиративная) структура проекта. Текущая рабочая
> структура — см. README.md (монорепо apps/ + packages/). Блок rust/ + wasm/
> — возможное будущее ядро (решение «Rust vs OCCT-WASM» ещё не принято;
> ядро уже изолировано за контрактом @mechcraft/cad-kernel).

MechCraft/
│
├── index.html
│
├── assets/
│   ├── logo.svg
│   ├── icons/
│   └── fonts/
│
├── css/
│   ├── interface.css
│   ├── workspace.css
│   └── themes.css
│
├── js/
│   ├── app.js
│   ├── viewport.js
│   ├── geometry.js
│   ├── parameters.js
│   ├── sketch.js
│   ├── history.js
│   ├── storage.js
│   └── export.js
│
├── rust/
│   ├── core/
│   ├── kernel/
│   ├── solver/
│   └── modeling/
│
├── wasm/
│   └── mechcraft_core.wasm
│
├── libraries/
├── templates/
├── projects/
├── documentation/
└── LICENSE
