declare module "opencascade.js" {
  /** Загрузка OCCT (LGPL-2.1). Возвращает модуль embind с классами OCCT. */
  export function initOpenCascade(): Promise<Record<string, any>>;
}
