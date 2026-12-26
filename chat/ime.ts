import type { KeyboardEvent } from "react";

/** 日本語などの変換中のキー入力か。Safari は確定の Enter で isComposing が先に false になるので、keyCode も見る。 */
export const isComposing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;
