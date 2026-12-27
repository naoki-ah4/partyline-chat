import { useSyncExternalStore } from "react";

/** 画面の幅が `maxWidth` 以下か。サーバーでは分からないので false にする。最初の表示に関わる出し分けは CSS で行う。 */
export const useNarrow = (maxWidth: number) => {
  const query = `(max-width: ${maxWidth}px)`;
  return useSyncExternalStore(
    (onChange) => {
      const media = matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
    () => false,
  );
};
