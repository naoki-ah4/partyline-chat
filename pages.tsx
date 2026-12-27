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
      <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
      <meta name="theme-color" content="#17171a" media="(prefers-color-scheme: dark)" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      {/* 指定しないと cookie を送らずに取りに行き、Access に止められる。 */}
      <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
    </head>
    <body>{children}</body>
  </html>
);
