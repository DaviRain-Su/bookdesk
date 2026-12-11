import type { HanConvertMode } from "./han";

export type ConvertHanFn = (text: string, mode: HanConvertMode | string) => string;

let loadedFn: ConvertHanFn | null = null;
let loadingPromise: Promise<ConvertHanFn> | null = null;

/** 返回已加载的繁简转换函数；尚未加载时返回 null。 */
export function getLoadedConvertHan(): ConvertHanFn | null {
  return loadedFn;
}

/** 按需加载繁简词表并缓存转换函数，仅在用户开启繁简转换后触发。 */
export function loadConvertHan(): Promise<ConvertHanFn> {
  if (loadedFn) return Promise.resolve(loadedFn);
  if (!loadingPromise) {
    loadingPromise = import("./han").then((mod) => {
      loadedFn = mod.convertHan;
      return mod.convertHan;
    });
  }
  return loadingPromise;
}
