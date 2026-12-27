import type { DocumentProps } from "crossbuck";
import "@fontsource-variable/m-plus-2/index.css";
import "./styles/tokens.css";
import "./styles/base.css";

export const root = "/pages";
export const pages = import.meta.glob("/pages/**/*.tsx");

export const Document = ({ children }: DocumentProps) => (
  <html lang="ja">
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content" />
    </head>
    <body>{children}</body>
  </html>
);
