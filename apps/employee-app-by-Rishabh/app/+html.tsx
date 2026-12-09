import { ScrollViewStyleReset } from "expo-router/html";
import type { ReactNode } from "react";

/**
 * Web-only root HTML. Used for Expo web / static PWA export (Android Chrome install).
 * Same RN screens render inside this shell via react-native-web.
 */
export default function Root({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"
        />
        <meta name="theme-color" content="#004ac6" />
        <meta name="application-name" content="iConnect+" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="iConnect+" />
        <meta
          name="description"
          content="Employee Self-Service — attendance, leave, payslips, and workplace"
        />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href="/favicon.png" type="image/png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180" />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: responsiveBackground }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

const responsiveBackground = `
html, body, #root {
  height: 100%;
  min-height: 100%;
  min-height: 100dvh;
  width: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
body {
  background-color: #f8f9ff;
  overscroll-behavior: none;
  /* Avoid mobile browser chrome making the first paint taller than the visual viewport. */
  position: fixed;
  inset: 0;
}
#root {
  display: flex;
  flex-direction: column;
  /* RN-web absolute stacks need a definite containing block from first paint. */
  position: relative;
}
#root > div {
  flex: 1;
  min-height: 0;
  width: 100%;
  height: 100%;
}
`;
