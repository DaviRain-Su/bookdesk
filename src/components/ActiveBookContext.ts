import { createContext } from "react";
import type { ReadingSettings } from "../mygo";

/// 当前画布上被选中的那本书。摘录卡用它来判断「这本书」还是「其他书」。
export const ActiveBookContext = createContext<string | null>(null);

/// 画布书卡继承的阅读外观（全局夜间主题、自选阅读字体与简繁设置）。
export const BookCardSettingsContext = createContext<ReadingSettings | undefined>(undefined);
