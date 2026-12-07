"use client";

import { useEffect, useState } from "react";
import { Apple, ExternalLink, Smartphone } from "lucide-react";
import { QRCodeCanvas } from "qrcode.react";

import { AppLogo } from "@/components/brand/app-logo";
import { Button } from "@/components/ui/button";

/** Official iConnect+ App Store listing. */
const APP_STORE_URL = "https://apps.apple.com/in/app/iconnect/id6838875125";
/** Employee self-service web app (Android / desktop fallback). */
const WEB_APP_URL = "https://ess.iconnectplus.in";
/** Canonical smart-link URL encoded in printed QR codes. */
const SMART_LINK_URL = "https://iconnectplus.in/get-app";

type Platform = "ios" | "android" | "other";

function detectPlatform(ua: string): Platform {
  const value = ua.toLowerCase();
  if (/iphone|ipad|ipod/.test(value)) return "ios";
  // iPadOS 13+ may report as Macintosh with touch
  if (/macintosh/.test(value) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1) {
    return "ios";
  }
  if (/android/.test(value)) return "android";
  return "other";
}

export default function GetAppPage() {
  const [platform, setPlatform] = useState<Platform | null>(null);

  useEffect(() => {
    const detected = detectPlatform(navigator.userAgent);
    setPlatform(detected);

    if (detected === "ios") {
      window.location.replace(APP_STORE_URL);
      return;
    }
    if (detected === "android") {
      window.location.replace(WEB_APP_URL);
    }
  }, []);

  const redirecting = platform === "ios" || platform === "android";

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center px-6 py-12">
        <div className="mb-8 flex items-center gap-3">
          <AppLogo size={44} priority />
          <div>
            <p className="text-sm font-semibold tracking-tight text-foreground">iConnect+</p>
            <p className="text-xs text-muted-foreground">Employee self-service</p>
          </div>
        </div>

        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {redirecting ? "Opening your app…" : "Get the iConnect+ app"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {redirecting
            ? platform === "ios"
              ? "Taking you to the App Store."
              : "Opening the employee web app."
            : "Scan the QR on your phone, or pick your platform below."}
        </p>

        {redirecting ? (
          <div className="mt-8 space-y-3">
            <p className="text-sm text-muted-foreground">If nothing happens, use the button:</p>
            <Button asChild className="w-full cursor-pointer transition-colors duration-200">
              <a href={platform === "ios" ? APP_STORE_URL : WEB_APP_URL}>
                Continue
                <ExternalLink className="ml-2 size-4" aria-hidden />
              </a>
            </Button>
          </div>
        ) : (
          <div className="mt-8 space-y-6">
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-6">
              <QRCodeCanvas
                value={SMART_LINK_URL}
                size={180}
                includeMargin
                level="M"
                bgColor="transparent"
                fgColor="currentColor"
                className="text-foreground"
              />
              <p className="text-center text-xs text-muted-foreground">
                Scan with your phone camera
              </p>
            </div>

            <div className="grid gap-3">
              <Button asChild className="w-full cursor-pointer transition-colors duration-200">
                <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
                  <Apple className="mr-2 size-4" aria-hidden />
                  Download on the App Store
                </a>
              </Button>
              <Button
                asChild
                variant="outline"
                className="w-full cursor-pointer transition-colors duration-200"
              >
                <a href={WEB_APP_URL} target="_blank" rel="noopener noreferrer">
                  <Smartphone className="mr-2 size-4" aria-hidden />
                  Open Android / web app
                </a>
              </Button>
            </div>

            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li>iPhone / iPad → App Store</li>
              <li>Android → web app at ess.iconnectplus.in</li>
            </ul>
          </div>
        )}
      </div>
    </main>
  );
}
